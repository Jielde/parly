package com.parly

import android.content.Context
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableMap
import java.io.File
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap

/**
 * Speech that goes to an output of the caller's choosing: the earphone or the
 * phone's own loudspeaker.
 *
 * The platform's text-to-speech plays through a route the app cannot pick, so
 * with an earphone connected everything it says goes to the earphone. This
 * module keeps a TextToSpeech instance of its own, has it synthesise to a
 * file, and plays the PCM the engine hands over meanwhile through an
 * AudioTrack whose preferred device is set: see [RoutedSpeechPlayer].
 *
 * It only ever plays. The audio mode and Bluetooth SCO are left alone, so the
 * microphone stays the phone's own.
 *
 * The JS side (src/services/tts/routedSpeechNative.ts) is the only caller and
 * treats every refusal here as "say it the ordinary way".
 */
class RoutedSpeechModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

  private enum class EngineState { NONE, STARTING, READY, FAILED }

  /** What a call to [withEngine] has to do once the lock is released. */
  private enum class EngineStep { RUN, WAIT, START }

  private class Settled(val engine: TextToSpeech?, val waiting: List<(TextToSpeech?) -> Unit>)

  private val audioManager: AudioManager =
      reactContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager


  /** Guards the engine, its state and everything queued on it. */
  private val lock = Any()
  private var engine: TextToSpeech? = null
  private var engineState = EngineState.NONE
  /** The engine's answer to its own start-up, until [settleEngine] reads it. */
  private var initStatus: Int? = null
  private val waitingForEngine = ArrayList<(TextToSpeech?) -> Unit>()
  private var voicesByName: Map<String, Voice> = emptyMap()
  /** The voice the engine was last given, to skip setting it again. */
  private var appliedVoice: String? = null
  /** Bumped by stop(): a request from before it must not speak after it. */
  private var stopCount = 0
  private var fileCount = 0
  private var watchingDevices = false

  /** Utterances the engine or the player still has. */
  private val live = ConcurrentHashMap<String, RoutedUtterance>()

  /** What the player asks of this module, and what it reports back. */
  private val host =
      object : RoutedSpeechHost {
        override fun outputDevice(output: String): AudioDeviceInfo? {
          val devices = audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
          return if (output == OUTPUT_SPEAKER) builtInSpeaker(devices) else earphone(devices)
        }

        override fun onStarted(utterance: RoutedUtterance) {
          emit(EVENT_UTTERANCE, utteranceEvent("start", utterance))
        }

        override fun onFinished(utterance: RoutedUtterance, misrouted: Boolean) {
          live.remove(utterance.id, utterance)
          if (misrouted) {
            Log.w(NAME, "${utterance.id} did not play on the ${utterance.output} output")
          }
          val event = utteranceEvent("finish", utterance)
          event.putBoolean("misrouted", misrouted)
          emit(EVENT_UTTERANCE, event)
        }

        override fun onFailed(utterance: RoutedUtterance, reason: String, audible: Boolean) {
          live.remove(utterance.id, utterance)
          Log.w(NAME, "${utterance.id} failed: $reason")
          val event = utteranceEvent("error", utterance)
          event.putString("message", reason)
          event.putBoolean("audible", audible)
          emit(EVENT_UTTERANCE, event)
        }
      }

  private val player = RoutedSpeechPlayer(host)

  private val deviceCallback =
      object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) {
          emit(EVENT_OUTPUTS, describeOutputs())
        }

        override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) {
          emit(EVENT_OUTPUTS, describeOutputs())
        }
      }

  private val progress =
      object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) {
          // Synthesis began. What the listener hears starts with the player.
        }

        override fun onBeginSynthesis(
            utteranceId: String?,
            sampleRateInHz: Int,
            audioFormat: Int,
            channelCount: Int,
        ) {
          signal(utteranceId, SpeechSignal.Format(sampleRateInHz, audioFormat, channelCount))
        }

        override fun onAudioAvailable(utteranceId: String?, audio: ByteArray?) {
          // The array is a copy made for this callback: keeping it is safe.
          if (audio != null) signal(utteranceId, SpeechSignal.Audio(audio))
        }

        override fun onDone(utteranceId: String?) {
          signal(utteranceId, SpeechSignal.Done)
        }

        @Deprecated("Deprecated in Java")
        override fun onError(utteranceId: String?) {
          signal(utteranceId, SpeechSignal.Failed("synthesis failed"))
        }

        override fun onError(utteranceId: String?, errorCode: Int) {
          signal(utteranceId, SpeechSignal.Failed("synthesis failed ($errorCode)"))
        }

        override fun onStop(utteranceId: String?, interrupted: Boolean) {
          // After our own stop() the utterance is no longer in `live` and this
          // reaches nobody; anything else that stops it is a failure.
          signal(utteranceId, SpeechSignal.Failed("synthesis stopped"))
        }
      }

  override fun getName(): String = NAME

  override fun initialize() {
    super.initialize()
    watchDevices()
  }

  /** Idempotent, and also done at the first question about the outputs: the
   *  changes must reach JS whichever of the two comes first. */
  private fun watchDevices() {
    synchronized(lock) {
      if (watchingDevices) return
      watchingDevices = true
    }
    // A null handler means the main thread's.
    audioManager.registerAudioDeviceCallback(deviceCallback, null)
  }

  override fun invalidate() {
    val wasWatching =
        synchronized(lock) {
          val watching = watchingDevices
          watchingDevices = false
          watching
        }
    if (wasWatching) audioManager.unregisterAudioDeviceCallback(deviceCallback)
    val closing =
        synchronized(lock) {
          stopCount += 1
          cancelLive()
          val current = engine
          engine = null
          engineState = EngineState.NONE
          waitingForEngine.clear()
          current
        }
    player.shutdown()
    closing?.shutdown()
    super.invalidate()
  }

  /** `{ earphone: { kind, name } | null, speaker: boolean }` */
  @ReactMethod
  fun getOutputs(promise: Promise) {
    watchDevices()
    promise.resolve(describeOutputs())
  }

  /** The engine's voices, in the form react-native-tts lists them. */
  @ReactMethod
  fun voices(promise: Promise) {
    withEngine { ready ->
      if (ready == null) {
        promise.reject(CODE_UNAVAILABLE, "The speech engine did not start")
      } else {
        val listed = Arguments.createArray()
        synchronized(lock) {
          voicesByName = readVoices(ready)
          for (voice in voicesByName.values) {
            val entry = Arguments.createMap()
            entry.putString("id", voice.name)
            entry.putString("language", voice.locale.toLanguageTag())
            entry.putInt("quality", voice.quality)
            entry.putBoolean("networkConnectionRequired", voice.isNetworkConnectionRequired)
            entry.putBoolean(
                "notInstalled",
                voice.features?.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED) == true)
            listed.pushMap(entry)
          }
        }
        promise.resolve(listed)
      }
    }
  }

  /**
   * Queues one sentence. `request` is `{ utteranceId, text, voiceId | null,
   * locale, rate, output }`. Resolves once the engine has accepted it; what
   * happens to it afterwards arrives as [EVENT_UTTERANCE] events.
   */
  @ReactMethod
  fun speak(request: ReadableMap, promise: Promise) {
    val utteranceId = request.getString("utteranceId")
    val text = request.getString("text")
    val locale = request.getString("locale")
    val output = request.getString("output")
    if (utteranceId == null || text == null || locale == null ||
        (output != OUTPUT_EARPHONE && output != OUTPUT_SPEAKER)) {
      promise.reject(CODE_REFUSED, "Malformed speech request")
      return
    }
    val voiceId = if (request.hasKey("voiceId") && !request.isNull("voiceId")) request.getString("voiceId") else null
    val rate = request.getDouble("rate").toFloat()
    val requestedAt = synchronized(lock) { stopCount }

    withEngine { ready ->
      if (ready == null) {
        promise.reject(CODE_UNAVAILABLE, "The speech engine did not start")
      } else {
        synchronized(lock) {
          if (stopCount != requestedAt) {
            promise.reject(CODE_REFUSED, "Stopped before it was queued")
          } else if (text.length > TextToSpeech.getMaxSpeechInputLength()) {
            promise.reject(CODE_REFUSED, "Text too long for the engine")
          } else if (!applyVoice(ready, voiceId, locale)) {
            promise.reject(CODE_NO_VOICE, "No voice for $locale")
          } else {
            ready.setSpeechRate(rate)
            val utterance = RoutedUtterance(utteranceId, output, nextFile())
            live[utteranceId] = utterance
            // The request joins the engine's queue behind the ones before it.
            val queued = ready.synthesizeToFile(text, Bundle(), utterance.file, utteranceId)
            if (queued == TextToSpeech.SUCCESS) {
              player.enqueue(utterance)
              promise.resolve(null)
            } else {
              live.remove(utteranceId)
              promise.reject(CODE_REFUSED, "The engine refused the sentence")
            }
          }
        }
      }
    }
  }

  /** Silences the sentence being played and drops the ones queued behind it. */
  @ReactMethod
  fun stop() {
    synchronized(lock) {
      stopCount += 1
      cancelLive()
      engine?.stop()
    }
    player.silence()
  }

  // ── Engine ────────────────────────────────────────────────────────────────

  /**
   * Runs [action] with the engine once it is ready, or with null when it
   * could not be started. The engine is created at the first call: binding to
   * the speech service is not something to do to an app that never routes.
   */
  private fun withEngine(action: (TextToSpeech?) -> Unit) {
    val step =
        synchronized(lock) {
          when (engineState) {
            EngineState.READY -> EngineStep.RUN
            EngineState.STARTING -> {
              waitingForEngine.add(action)
              EngineStep.WAIT
            }
            // Never started, or failed last time: an engine installed since
            // deserves another try.
            EngineState.NONE, EngineState.FAILED -> {
              waitingForEngine.add(action)
              engineState = EngineState.STARTING
              initStatus = null
              EngineStep.START
            }
          }
        }
    when (step) {
      EngineStep.RUN -> action(synchronized(lock) { engine })
      EngineStep.WAIT -> Unit
      EngineStep.START -> {
        // The listener can be called from inside this constructor, before
        // there is an instance to keep: `settleEngine` waits for both.
        val created =
            TextToSpeech(reactApplicationContext, TextToSpeech.OnInitListener { status ->
              synchronized(lock) { initStatus = status }
              settleEngine()
            })
        synchronized(lock) { engine = created }
        settleEngine()
      }
    }
  }

  /** Once the instance exists and has answered: releases whoever waited. */
  private fun settleEngine() {
    val settled =
        synchronized(lock) {
          val created = engine
          val status = initStatus
          if (created == null || status == null || engineState != EngineState.STARTING) {
            null
          } else {
            initStatus = null
            val usable =
                if (status == TextToSpeech.SUCCESS) {
                  created.setOnUtteranceProgressListener(progress)
                  engineState = EngineState.READY
                  created
                } else {
                  engine = null
                  engineState = EngineState.FAILED
                  created.shutdown()
                  null
                }
            val waiting = ArrayList(waitingForEngine)
            waitingForEngine.clear()
            Settled(usable, waiting)
          }
        } ?: return
    for (action in settled.waiting) action(settled.engine)
  }

  /** Some engines throw from getVoices(); none of them is a reason to crash. */
  private fun readVoices(ready: TextToSpeech): Map<String, Voice> =
      try {
        val byName = LinkedHashMap<String, Voice>()
        for (voice in ready.voices ?: emptySet<Voice>()) byName[voice.name] = voice
        byName
      } catch (e: Exception) {
        emptyMap()
      }

  /** Selects the voice, or failing that the locale. False when neither exists. */
  private fun applyVoice(ready: TextToSpeech, voiceId: String?, locale: String): Boolean {
    if (voiceId != null) {
      if (voiceId == appliedVoice) return true
      if (!voicesByName.containsKey(voiceId)) voicesByName = readVoices(ready)
      val voice = voicesByName[voiceId]
      if (voice != null && ready.setVoice(voice) == TextToSpeech.SUCCESS) {
        appliedVoice = voiceId
        return true
      }
    }
    appliedVoice = null
    val support = ready.setLanguage(Locale.forLanguageTag(locale))
    return support != TextToSpeech.LANG_MISSING_DATA && support != TextToSpeech.LANG_NOT_SUPPORTED
  }

  private fun nextFile(): File {
    val directory = File(reactApplicationContext.cacheDir, "routed-speech")
    directory.mkdirs()
    fileCount += 1
    return File(directory, "sentence-$fileCount.wav")
  }

  /** Call with [lock] held. */
  private fun cancelLive() {
    for (utterance in live.values) utterance.cancelled = true
    live.clear()
  }

  private fun signal(utteranceId: String?, signal: SpeechSignal) {
    if (utteranceId == null) return
    live[utteranceId]?.signals?.add(signal)
  }

  // ── Outputs ───────────────────────────────────────────────────────────────

  private fun builtInSpeaker(devices: Array<AudioDeviceInfo>): AudioDeviceInfo? =
      devices.firstOrNull { it.isSink && it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }

  /** The connected earphone, the kind listed first in [EARPHONE_TYPES] winning. */
  private fun earphone(devices: Array<AudioDeviceInfo>): AudioDeviceInfo? {
    for (type in EARPHONE_TYPES) {
      val match = devices.firstOrNull { it.isSink && it.type == type }
      if (match != null) return match
    }
    return null
  }

  private fun describeOutputs(): WritableMap {
    val devices = audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
    val outputs = Arguments.createMap()
    outputs.putBoolean("speaker", builtInSpeaker(devices) != null)
    val connected = earphone(devices)
    if (connected == null) {
      outputs.putNull("earphone")
    } else {
      val described = Arguments.createMap()
      val bluetooth =
          connected.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP ||
              connected.type == AudioDeviceInfo.TYPE_BLE_HEADSET
      described.putString(
          "kind",
          when {
            bluetooth -> "bluetooth"
            connected.type == AudioDeviceInfo.TYPE_USB_HEADSET -> "usb"
            else -> "wired"
          })
      // Only a Bluetooth device has a name of its own; the others report the
      // phone's model, which is no name for an earphone.
      val name = connected.productName?.toString()?.trim()
      if (bluetooth && !name.isNullOrEmpty() && name != Build.MODEL) {
        described.putString("name", name)
      } else {
        described.putNull("name")
      }
      outputs.putMap("earphone", described)
    }
    return outputs
  }

  // ── Events ────────────────────────────────────────────────────────────────

  private fun utteranceEvent(type: String, utterance: RoutedUtterance): WritableMap {
    val event = Arguments.createMap()
    event.putString("type", type)
    event.putString("utteranceId", utterance.id)
    return event
  }

  private fun emit(eventName: String, payload: WritableMap) {
    val context = reactApplicationContext
    if (context.hasActiveReactInstance()) context.emitDeviceEvent(eventName, payload)
  }

  companion object {
    const val NAME = "ParlyRoutedSpeech"
    const val OUTPUT_EARPHONE = "earphone"
    const val OUTPUT_SPEAKER = "speaker"

    private const val EVENT_OUTPUTS = "ParlyRoutedSpeechOutputs"
    private const val EVENT_UTTERANCE = "ParlyRoutedSpeechUtterance"

    private const val CODE_NO_VOICE = "no_voice"
    private const val CODE_REFUSED = "refused"
    private const val CODE_UNAVAILABLE = "unavailable"

    /**
     * What counts as an earphone, most likely to be in an ear first. The
     * constants newer than this app's minimum SDK are plain numbers that an
     * older system never reports. Bluetooth SCO is left out on purpose: it is
     * the telephony link, and using it would take the microphone with it.
     */
    private val EARPHONE_TYPES =
        intArrayOf(
            AudioDeviceInfo.TYPE_BLE_HEADSET,
            AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
            AudioDeviceInfo.TYPE_WIRED_HEADSET,
            AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
            AudioDeviceInfo.TYPE_USB_HEADSET,
        )
  }
}
