import fs from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import type { CommandRunner } from '../../shared/types';

type OnLines = (lines: string[], newOffset: number) => void;

/** Splits decoded text into complete lines; whatever follows the last '\n' waits for more. */
export class LineBuffer {
  private rest = '';

  push(chunk: string): string[] {
    const parts = (this.rest + chunk).split('\n');
    this.rest = parts.pop()!;
    return parts;
  }

  get pendingBytes(): number {
    return Buffer.byteLength(this.rest, 'utf8');
  }
}

/** Shared by both followers: the offset moves only past complete lines (each line's bytes plus its '\n'). */
class OffsetLines {
  private buf = new LineBuffer();
  constructor(private offset: number, private onLines: OnLines) {}

  push(text: string): void {
    const lines = this.buf.push(text);
    if (lines.length === 0) return;
    for (const l of lines) this.offset += Buffer.byteLength(l, 'utf8') + 1;
    this.onLines(lines, this.offset);
  }
}

export class LocalFollower {
  private watcher: fs.FSWatcher | null = null;
  private readPos: number; // next byte to read; runs ahead of the emitted offset by the pending partial line
  private decoder = new StringDecoder('utf8'); // holds a multi-byte character split across reads
  private out: OffsetLines;

  /** `onEnded`: the watch failed (stop() doesn't call it). */
  constructor(private path: string, startOffset: number, onLines: OnLines, private onEnded?: () => void) {
    this.readPos = startOffset;
    this.out = new OffsetLines(startOffset, onLines);
  }

  start(): void {
    if (this.watcher) return;
    this.watcher = fs.watch(this.path, () => this.read());
    this.watcher.on('error', () => {
      this.stop(); // file deleted: stop rather than crash the main process
      this.onEnded?.();
    });
    this.read();
    // On macOS a file watch is a kqueue event that libuv registers only at the next poll phase, so a
    // write landing before then fires no event. Two check phases always have a poll between them, so
    // reading once more after the second hop catches that write; later writes fire events.
    setImmediate(() => setImmediate(() => this.read()));
  }

  stop(): void {
    this.watcher?.close();
    this.watcher = null;
  }

  // ponytail: sync reads, so watch events can't overlap and nothing is in flight after stop().
  // Chunked, so memory stays bounded; the main thread blocks while catching up on a big file.
  private read(): void {
    if (!this.watcher) return;
    let fd: number;
    try {
      fd = fs.openSync(this.path, 'r');
    } catch {
      return; // gone or unreadable right now; the next event retries
    }
    try {
      const chunk = Buffer.alloc(64 * 1024);
      let n: number;
      while (this.watcher && (n = fs.readSync(fd, chunk, 0, chunk.length, this.readPos)) > 0) {
        this.readPos += n;
        this.out.push(this.decoder.write(chunk.subarray(0, n)));
      }
    } finally {
      fs.closeSync(fd);
    }
  }
}

export class RemoteFollower {
  private handle: { stop(): void } | null = null;
  private out: OffsetLines;
  /** The stream ended (stopped, or the connection dropped); a new follower carries on from the stored offset. */
  ended = false;

  /** `onEnded`: the stream ended by itself, such as the connection dropping (stop() doesn't call it). */
  constructor(private runner: CommandRunner, private path: string, private startOffset: number, onLines: OnLines, private onEnded?: () => void) {
    this.out = new OffsetLines(startOffset, onLines);
  }

  start(): void {
    if (this.handle) return;
    // tail -c +N is 1-based. The runner decodes stdout as UTF-8 and keeps split characters whole.
    const h = this.runner.stream(['tail', '-c', `+${this.startOffset + 1}`, '-F', this.path], (text) => {
      if (this.handle) this.out.push(text);
    });
    this.handle = h;
    void h.done.then(() => {
      this.ended = true;
      if (this.handle === h) this.onEnded?.();
    });
  }

  stop(): void {
    this.handle?.stop();
    this.handle = null;
  }
}
