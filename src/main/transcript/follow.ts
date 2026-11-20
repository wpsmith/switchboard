import { watch, FSWatcher, openSync, readSync, closeSync } from 'fs';
import type { CommandRunner } from '../../shared/types';

export class LineBuffer {
  private textBuffer = '';

  push(chunk: string): string[] {
    this.textBuffer += chunk;

    const lines: string[] = [];
    let start = 0;

    while (true) {
      const newlineIndex = this.textBuffer.indexOf('\n', start);
      if (newlineIndex === -1) break;

      lines.push(this.textBuffer.slice(start, newlineIndex));
      start = newlineIndex + 1;
    }

    if (start > 0) {
      this.textBuffer = this.textBuffer.slice(start);
    }

    return lines;
  }

  get pendingBytes(): number {
    return Buffer.from(this.textBuffer, 'utf8').length;
  }
}

// Internal helper for byte-level line extraction
class ByteLineExtractor {
  private buffer = Buffer.alloc(0);

  push(bytes: Buffer): string[] {
    this.buffer = Buffer.concat([this.buffer, bytes]);

    const lines: string[] = [];
    let searchStart = 0;

    while (true) {
      const newlineIndex = this.buffer.indexOf(0x0a, searchStart);
      if (newlineIndex === -1) break;

      const lineBuffer = this.buffer.slice(searchStart, newlineIndex);
      lines.push(lineBuffer.toString('utf8'));
      searchStart = newlineIndex + 1;
    }

    if (searchStart > 0) {
      this.buffer = this.buffer.slice(searchStart);
    }

    return lines;
  }

  get pendingBytes(): number {
    return this.buffer.length;
  }
}

export class LocalFollower {
  private watcher: FSWatcher | null = null;
  private pollInterval: NodeJS.Timeout | null = null;
  private extractor = new ByteLineExtractor();
  private currentOffset: number;
  private readonly usePolling: boolean;

  constructor(
    private path: string,
    private startOffset: number,
    private onLines: (lines: string[], newOffset: number) => void,
    options?: { usePolling?: boolean }
  ) {
    this.currentOffset = startOffset;
    this.usePolling = options?.usePolling ?? false;
  }

  start(): void {
    if (this.watcher || this.pollInterval) return;

    // Read any content already present
    this.readNewContent();

    if (this.usePolling) {
      // Polling mode for tests (more reliable in test environments)
      this.pollInterval = setInterval(() => {
        this.readNewContent();
      }, 50);
    } else {
      // fs.watch mode for production (efficient)
      this.watcher = watch(this.path, () => {
        this.readNewContent();
      });
    }
  }

  stop(): void {
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
  }

  private readNewContent(): void {
    let fd: number | null = null;
    try {
      fd = openSync(this.path, 'r');
      const buffer = Buffer.alloc(64 * 1024); // 64KB chunks

      while (true) {
        const bytesRead = readSync(fd, buffer, 0, buffer.length, this.currentOffset);
        if (bytesRead === 0) break;

        const bytesChunk = buffer.slice(0, bytesRead);
        const beforePending = this.extractor.pendingBytes;
        const lines = this.extractor.push(bytesChunk);

        // Advance offset by the bytes consumed (including newlines)
        const afterPending = this.extractor.pendingBytes;
        const consumed = bytesRead - (afterPending - beforePending);
        this.currentOffset += consumed;

        if (lines.length > 0) {
          this.onLines(lines, this.currentOffset);
        }
      }
    } catch (err) {
      // File might not exist yet or be temporarily unavailable
    } finally {
      if (fd !== null) {
        closeSync(fd);
      }
    }
  }
}

export class RemoteFollower {
  private handle: { stop(): void; done: Promise<any> } | null = null;
  private extractor = new ByteLineExtractor();
  private currentOffset: number;

  constructor(
    private runner: CommandRunner,
    private path: string,
    private startOffset: number,
    private onLines: (lines: string[], newOffset: number) => void
  ) {
    this.currentOffset = startOffset;
  }

  start(): void {
    if (this.handle) return;

    // tail -c +N is 1-indexed, so offset 0 means +1, offset 100 means +101
    const tailOffset = this.startOffset + 1;

    this.handle = this.runner.stream(
      ['tail', '-c', `+${tailOffset}`, '-F', this.path],
      (chunk: string) => {
        // Treat string as binary data to preserve raw bytes
        // This handles partial UTF-8 sequences that come from stream chunks
        const bytes = Buffer.from(chunk, 'binary');
        const beforePending = this.extractor.pendingBytes;
        const lines = this.extractor.push(bytes);

        const afterPending = this.extractor.pendingBytes;
        const consumed = bytes.length - (afterPending - beforePending);
        this.currentOffset += consumed;

        if (lines.length > 0) {
          this.onLines(lines, this.currentOffset);
        }
      }
    );
  }

  stop(): void {
    if (this.handle) {
      this.handle.stop();
      this.handle = null;
    }
  }
}
