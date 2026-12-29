// The page and its converter workers exchange one task, any number of
// progress reports and one result or error. A fresh worker runs each task,
// as the Raycast extension does, so cancelling is terminating it.

type Reply = { progress: number } | { result: unknown } | { error: string };

/** In a worker: one of this site's own files, such as a WebAssembly binary. */
export async function fetchBytes(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error("This page could not load the converter's files. Reload it and try again.");
  return new Uint8Array(await response.arrayBuffer());
}

/** In a worker: answer each task with `handle`. */
export function respond<Task>(handle: (task: Task, progress: (fraction: number) => void) => Promise<unknown>) {
  const reply = (message: Reply) => self.postMessage(message);
  self.onmessage = ({ data }: MessageEvent<Task>) => {
    handle(data, (progress) => reply({ progress })).then(
      (result) => reply({ result }),
      (error: unknown) => reply({ error: error instanceof Error ? error.message : String(error) }),
    );
  };
}

/** On the page: run one task in a new worker. */
export function run<T>(start: () => Worker, task: unknown, signal: AbortSignal, progress?: (fraction: number) => void) {
  signal.throwIfAborted();
  const worker = start();
  return new Promise<T>((resolve, reject) => {
    const finish = (error?: unknown, result?: unknown) => {
      signal.removeEventListener("abort", abort);
      worker.terminate();
      if (error === undefined) resolve(result as T);
      else reject(error);
    };
    const abort = () => finish(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if ("progress" in data) progress?.(data.progress);
      else if ("error" in data) finish(new Error(data.error));
      else finish(undefined, data.result);
    };
    worker.onerror = (event) => {
      event.preventDefault();
      finish(new Error(event.message || "The converter stopped unexpectedly."));
    };
    worker.postMessage(task);
  });
}
