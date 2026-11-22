// The worker thread behind runScan (plan Task 6): one scan, one message, then runScan terminates it.
import { parentPort, threadId, workerData } from 'node:worker_threads';
import { scanProject, type ScanOptions } from './scan';

const o = (workerData as { scan?: ScanOptions } | null)?.scan;
if (parentPort && o) {
  const port = parentPort;
  scanProject(o).then(
    // `thread` is for the integration test, which checks the scan ran off the main thread.
    (result) => port.postMessage({ result: { ...result, thread: threadId } }),
    (e: unknown) => port.postMessage({ error: e instanceof Error ? e.message : String(e) })
  );
}
