// The last seconds of what the microphone heard, in memory only.

const SAMPLES_PER_MS = 16;

export class RecentAudio {
  private readonly chunks: Int16Array[] = [];
  private samples = 0;

  constructor(private readonly keepMs: number) {}

  add(chunk: Int16Array): void {
    this.chunks.push(chunk);
    this.samples += chunk.length;
    while (this.samples - this.chunks[0].length >= this.keepMs * SAMPLES_PER_MS) {
      this.samples -= this.chunks[0].length;
      this.chunks.shift();
    }
  }

  last(ms: number): Int16Array {
    const all = new Int16Array(this.samples);
    let at = 0;
    for (const chunk of this.chunks) {
      all.set(chunk, at);
      at += chunk.length;
    }
    return all.subarray(Math.max(0, all.length - Math.round(ms * SAMPLES_PER_MS)));
  }
}
