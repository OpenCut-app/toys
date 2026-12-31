type Reply = { progress: number } | { result: unknown } | { error: string };

export async function fetchBytes(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error("This page could not load the converter's files. Reload it and try again.");
  return new Uint8Array(await response.arrayBuffer());
}

export function respond<Task>(handle: (task: Task, progress: (fraction: number) => void) => Promise<unknown>) {
  const reply = (message: Reply) => self.postMessage(message);
  self.onmessage = ({ data }: MessageEvent<Task>) => {
    handle(data, (progress) => reply({ progress })).then(
      (result) => reply({ result }),
      (error: unknown) => reply({ error: error instanceof Error ? error.message : String(error) }),
    );
  };
}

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
