package com.parly

import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Build
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/** What the speech engine reports about one utterance, in the order it happens. */
internal sealed class SpeechSignal {
  /** The PCM format of the [Audio] chunks that follow. */
  class Format(val sampleRate: Int, val encoding: Int, val channels: Int) : SpeechSignal()

  class Audio(val bytes: ByteArray) : SpeechSignal()

  /** Synthesis is complete: every chunk has been delivered, the file is whole. */
  object Done : SpeechSignal()

  class Failed(val reason: String) : SpeechSignal()
}

/** One sentence on its way from the engine to an output device. */
internal class RoutedUtterance(
    val id: String,
    /** [RoutedSpeechModule.OUTPUT_EARPHONE] or [RoutedSpeechModule.OUTPUT_SPEAKER]. */
    val output: String,
    /** Where the engine writes the audio it also streams to us. */
    val file: File,
) {
  val signals = LinkedBlockingQueue<SpeechSignal>()

  /** Set by stop(): the player drops the utterance without reporting anything. */
  @Volatile var cancelled = false
}

/** What the player needs from the module that owns it. */
internal interface RoutedSpeechHost {
  /** The device to play on, or null to leave the routing to the system. */
  fun outputDevice(output: String): AudioDeviceInfo?

  fun onStarted(utterance: RoutedUtterance)

  fun onFinished(utterance: RoutedUtterance, misrouted: Boolean)

  /** [audible] says whether any of the sentence had already been played. */
  fun onFailed(utterance: RoutedUtterance, reason: String, audible: Boolean)
}

/**
 * Plays utterances one after another, each on the output it asks for.
 *
 * The engine synthesises faster than speech is spoken and hands the PCM over
 * as it is produced, so a sentence starts playing while the rest of it is
 * still being synthesised. The chunks are queued per utterance and written by
 * this class's own thread: writing to an AudioTrack blocks for as long as the
 * audio lasts, and the thread the engine calls back on is not ours to hold.
 *
 * The waiting at the end of an utterance follows the platform's own speech
 * player (BlockingAudioTrack in android.speech.tts): the playback head is
 * polled until it reaches what was written, and a sentence too short to
 * reach the level at which the track starts, which the mixer would otherwise
 * wait on for ever, is stopped and timed instead.
 */
internal class RoutedSpeechPlayer(private val host: RoutedSpeechHost) {

  private class PlaybackFailure(val reason: String) : Exception(reason)

  /** An open AudioTrack and what is needed to know when it has played out. */
  private class Session(
      val track: AudioTrack,
      val device: AudioDeviceInfo?,
      val sampleRate: Int,
      val frameBytes: Int,
  ) {
    var writtenBytes = 0L
  }

  private class WavFormat(val sampleRate: Int, val encoding: Int, val channels: Int)

  private val queue = LinkedBlockingQueue<RoutedUtterance>()
  private val threadLock = Any()
  private var thread: Thread? = null

  /** Guards [liveTrack], which stop() silences from another thread. */
  private val trackLock = Any()
  private var liveTrack: AudioTrack? = null

  /** The session of the utterance being played. Player thread only. */
  private var session: Session? = null

  fun enqueue(utterance: RoutedUtterance) {
    synchronized(threadLock) {
      if (thread == null) {
        val started = Thread({ runLoop() }, "ParlyRoutedSpeech")
        started.isDaemon = true
        started.start()
        thread = started
      }
    }
    queue.add(utterance)
  }

  /**
   * Cuts the audio that is playing right now. The caller marks the utterances
   * cancelled first; this only makes the silence immediate, where the player
   * thread would otherwise notice at its next write.
   */
  fun silence() {
    synchronized(trackLock) {
      val track = liveTrack ?: return
      try {
        track.pause()
        track.flush()
      } catch (e: IllegalStateException) {
        // Not initialised or already released: there is nothing to silence.
      }
    }
  }

  fun shutdown() {
    silence()
    synchronized(threadLock) {
      thread?.interrupt()
      thread = null
    }
  }

  private fun runLoop() {
    try {
      while (true) {
        val utterance = queue.take()
        try {
          play(utterance)
        } finally {
          closeSession()
          utterance.file.delete()
        }
      }
    } catch (e: InterruptedException) {
      // shutdown()
    }
  }

  private fun play(utterance: RoutedUtterance) {
    var audible = false
    try {
      var synthesised = false
      var idleMs = 0L
      while (!synthesised) {
        if (utterance.cancelled) return
        val signal = utterance.signals.poll(SIGNAL_POLL_MS, TimeUnit.MILLISECONDS)
        if (signal == null) {
          idleMs += SIGNAL_POLL_MS
          if (idleMs >= SYNTHESIS_TIMEOUT_MS) throw PlaybackFailure("the engine went quiet")
          continue
        }
        idleMs = 0L
        when (signal) {
          is SpeechSignal.Format ->
              if (session == null) {
                open(utterance, signal.sampleRate, signal.encoding, signal.channels)
              }
          is SpeechSignal.Audio -> {
            val live = session ?: throw PlaybackFailure("audio arrived before its format")
            write(utterance, live, signal.bytes, signal.bytes.size)
            if (!audible && live.writtenBytes > 0L) {
              audible = true
              host.onStarted(utterance)
            }
          }
          is SpeechSignal.Failed -> throw PlaybackFailure(signal.reason)
          is SpeechSignal.Done -> synthesised = true
        }
      }

      // An engine that completed without streaming anything still wrote the
      // file: play that. The sentence starts later, but it is heard.
      if (session == null) {
        audible = playFile(utterance)
      }

      val played = session
      if (utterance.cancelled || played == null) return
      val misrouted = routedElsewhere(played)
      awaitPlayedOut(utterance, played)
      if (!utterance.cancelled) host.onFinished(utterance, misrouted)
    } catch (e: PlaybackFailure) {
      if (!utterance.cancelled) host.onFailed(utterance, e.reason, audible)
    } catch (e: IllegalStateException) {
      // AudioTrack.play/stop on a track the system has torn down.
      if (!utterance.cancelled) host.onFailed(utterance, "audio track: ${e.message}", audible)
    }
  }

  /** Opens a streaming track in the format given and points it at the output. */
  private fun open(
      utterance: RoutedUtterance,
      sampleRate: Int,
      encoding: Int,
      channels: Int,
  ): Session {
    val channelMask =
        when (channels) {
          1 -> AudioFormat.CHANNEL_OUT_MONO
          2 -> AudioFormat.CHANNEL_OUT_STEREO
          else -> throw PlaybackFailure("unsupported channel count $channels")
        }
    val sampleBytes =
        when (encoding) {
          AudioFormat.ENCODING_PCM_8BIT -> 1
          AudioFormat.ENCODING_PCM_16BIT -> 2
          AudioFormat.ENCODING_PCM_FLOAT -> 4
          else -> throw PlaybackFailure("unsupported encoding $encoding")
        }
    val minBufferBytes = AudioTrack.getMinBufferSize(sampleRate, channelMask, encoding)
    if (minBufferBytes <= 0) throw PlaybackFailure("no buffer size for $sampleRate Hz")
    val bufferBytes = maxOf(minBufferBytes, MIN_BUFFER_BYTES)

    val track =
        try {
          AudioTrack.Builder()
              // Media, not voice communication: that usage would move the
              // phone into its call routing, and the microphone with it.
              .setAudioAttributes(
                  AudioAttributes.Builder()
                      .setUsage(AudioAttributes.USAGE_MEDIA)
                      .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                      .build())
              .setAudioFormat(
                  AudioFormat.Builder()
                      .setSampleRate(sampleRate)
                      .setEncoding(encoding)
                      .setChannelMask(channelMask)
                      .build())
              .setBufferSizeInBytes(bufferBytes)
              .setTransferMode(AudioTrack.MODE_STREAM)
              .build()
        } catch (e: UnsupportedOperationException) {
          throw PlaybackFailure("audio track refused: ${e.message}")
        } catch (e: IllegalArgumentException) {
          throw PlaybackFailure("audio format refused: ${e.message}")
        }
    synchronized(trackLock) { liveTrack = track }
    val device = host.outputDevice(utterance.output)
    val opened = Session(track, device, sampleRate, sampleBytes * channels)
    session = opened

    // No device of the kind asked for (the earphone was unplugged since the
    // sentence was queued): the system's own routing is the right answer, and
    // it is what the track does when no preference is set.
    if (device != null && !track.setPreferredDevice(device)) {
      throw PlaybackFailure("the ${utterance.output} output was refused")
    }
    track.play()
    return opened
  }

  /** Writes all of [bytes] unless the utterance is cancelled first. */
  private fun write(utterance: RoutedUtterance, live: Session, bytes: ByteArray, length: Int) {
    val buffer = ByteBuffer.wrap(bytes, 0, length)
    var stalledMs = 0L
    while (buffer.hasRemaining()) {
      if (utterance.cancelled) return
      val written = live.track.write(buffer, buffer.remaining(), AudioTrack.WRITE_BLOCKING)
      if (written < 0) throw PlaybackFailure("audio write failed ($written)")
      if (written == 0) {
        // A blocking write that takes nothing: paused by silence(), which the
        // check above answers on the next pass, or a track that has stalled.
        stalledMs += WRITE_RETRY_MS
        if (stalledMs >= WRITE_STALL_MS) throw PlaybackFailure("audio write stalled")
        Thread.sleep(WRITE_RETRY_MS)
      } else {
        stalledMs = 0L
        live.writtenBytes += written
      }
    }
  }

  /** Whether the audio is coming out of a device other than the one asked for. */
  private fun routedElsewhere(played: Session): Boolean {
    val wanted = played.device ?: return false
    // Null unless the track is actually playing, which is then no evidence.
    val actual = played.track.routedDevice ?: return false
    return actual.id != wanted.id
  }

  /** Returns once everything written has been played, or the utterance cancelled. */
  private fun awaitPlayedOut(utterance: RoutedUtterance, played: Session) {
    if (played.writtenBytes == 0L) return
    val totalFrames = played.writtenBytes / played.frameBytes
    // Asked of the track now, not when it was opened: pointing it at another
    // output has the system build it again there, with a buffer of that
    // output's choosing.
    if (totalFrames < startThresholdFrames(played.track)) {
      stopAndWaitOut(utterance, played, totalFrames)
      return
    }
    var lastHead = -1L
    var stalledMs = 0L
    while (!utterance.cancelled) {
      // A signed int holding an unsigned frame count.
      val head = played.track.playbackHeadPosition.toLong() and 0xFFFFFFFFL
      if (head >= totalFrames) return
      if (head == lastHead) {
        stalledMs += DRAIN_POLL_MS
        if (head == 0L && stalledMs >= NEVER_STARTED_MS) {
          // Enough was written by the count above, and still nothing has
          // played: the track is waiting for more than it said it would.
          stopAndWaitOut(utterance, played, totalFrames)
          return
        }
        // The head stopped short of the end: the route died under the track.
        // The sentence is as played as it is going to be.
        if (stalledMs >= DRAIN_STALL_MS) return
      } else {
        lastHead = head
        stalledMs = 0L
      }
      Thread.sleep(DRAIN_POLL_MS)
    }
  }

  /**
   * How many frames the track must hold before it starts playing them. A
   * streaming track does not start on less, unless it is stopped.
   */
  private fun startThresholdFrames(track: AudioTrack): Long =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        track.startThresholdInFrames.toLong()
      } else {
        // Before Android 12 the level is not exposed; it is the capacity.
        track.bufferCapacityInFrames.toLong()
      }

  /**
   * Stops the track, which makes it play what it holds however little that
   * is, and waits out the length of the audio: a stopped track reports no
   * head position to follow.
   */
  private fun stopAndWaitOut(utterance: RoutedUtterance, played: Session, totalFrames: Long) {
    played.track.stop()
    var remainingMs = totalFrames * 1000L / played.sampleRate
    while (remainingMs > 0L && !utterance.cancelled) {
      val step = minOf(remainingMs, DRAIN_POLL_MS)
      Thread.sleep(step)
      remainingMs -= step
    }
  }

  /** Plays the finished WAV file. Returns whether anything was played. */
  private fun playFile(utterance: RoutedUtterance): Boolean {
    var audible = false
    try {
      RandomAccessFile(utterance.file, "r").use { wav ->
        val format = readWavFormat(wav) ?: throw PlaybackFailure("unreadable synthesis file")
        val live = open(utterance, format.sampleRate, format.encoding, format.channels)
        val block = ByteArray(FILE_BLOCK_BYTES)
        while (!utterance.cancelled) {
          val read = wav.read(block)
          if (read <= 0) break
          write(utterance, live, block, read)
          if (!audible && live.writtenBytes > 0L) {
            audible = true
            host.onStarted(utterance)
          }
        }
      }
    } catch (e: IOException) {
      throw PlaybackFailure("synthesis file: ${e.message}")
    }
    return audible
  }

  /**
   * Reads a RIFF/WAVE header up to the start of the samples, leaving the file
   * positioned on them. Null when it is not PCM this player can stream.
   */
  private fun readWavFormat(wav: RandomAccessFile): WavFormat? {
    val riff = ByteArray(12)
    wav.readFully(riff)
    if (tag(riff, 0) != "RIFF" || tag(riff, 8) != "WAVE") return null
    var format: WavFormat? = null
    val header = ByteArray(8)
    while (true) {
      wav.readFully(header)
      val size = ByteBuffer.wrap(header, 4, 4).order(ByteOrder.LITTLE_ENDIAN).int.toLong() and 0xFFFFFFFFL
      when (tag(header, 0)) {
        "data" -> return format
        "fmt " -> {
          if (size < 16L) return null
          val body = ByteArray(16)
          wav.readFully(body)
          val fields = ByteBuffer.wrap(body).order(ByteOrder.LITTLE_ENDIAN)
          val code = fields.short.toInt()
          val channels = fields.short.toInt()
          val sampleRate = fields.int
          fields.position(fields.position() + 6) // byte rate, block align
          val bits = fields.short.toInt()
          val encoding =
              when {
                code == WAV_PCM && bits == 8 -> AudioFormat.ENCODING_PCM_8BIT
                code == WAV_PCM && bits == 16 -> AudioFormat.ENCODING_PCM_16BIT
                code == WAV_FLOAT && bits == 32 -> AudioFormat.ENCODING_PCM_FLOAT
                else -> return null
              }
          format = WavFormat(sampleRate, encoding, channels)
          wav.seek(wav.filePointer + (size - 16L) + (size and 1L))
        }
        // Chunks are padded to an even length.
        else -> wav.seek(wav.filePointer + size + (size and 1L))
      }
    }
  }

  private fun tag(bytes: ByteArray, offset: Int): String = String(bytes, offset, 4, Charsets.US_ASCII)

  private fun closeSession() {
    val closing = session ?: return
    session = null
    synchronized(trackLock) {
      liveTrack = null
      try {
        closing.track.pause()
        closing.track.flush()
      } catch (e: IllegalStateException) {
        // Never initialised: release() below is still the right thing.
      }
      closing.track.release()
    }
  }

  private companion object {
    /** How often a waiting player looks at whether it has been cancelled. */
    const val SIGNAL_POLL_MS = 50L
    /** Silence from the engine, mid-utterance, after which it is given up on. */
    const val SYNTHESIS_TIMEOUT_MS = 20_000L
    /** The platform speech player's own floor for a track buffer. */
    const val MIN_BUFFER_BYTES = 8192
    const val WRITE_RETRY_MS = 10L
    const val WRITE_STALL_MS = 3_000L
    const val DRAIN_POLL_MS = 20L
    const val DRAIN_STALL_MS = 2_500L
    /** A head still at zero after this long is a track that has not started. */
    const val NEVER_STARTED_MS = 400L
    const val FILE_BLOCK_BYTES = 8192
    const val WAV_PCM = 1
    const val WAV_FLOAT = 3
  }
}
