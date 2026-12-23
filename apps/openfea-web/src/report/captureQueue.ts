interface CaptureQueue {
  enqueue: <T>(task: () => T | Promise<T>) => Promise<T>;
}

export function createCaptureQueue(): CaptureQueue {
  let tail: Promise<void> = Promise.resolve();
  return {
    enqueue: <T>(task: () => T | Promise<T>) => {
      const result = tail.then(task, task);
      tail = result.then(() => undefined, () => undefined);
      return result;
    }
  };
}

export function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}
