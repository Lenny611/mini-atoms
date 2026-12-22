const values = new Map<string, string>();
export function initializeStorage() {
  return new Promise<void>((resolve) => {
    function receive(event: MessageEvent) {
      if (
        event.source !== parent ||
        event.data?.type !== "mini-atoms:storage:snapshot"
      )
        return;
      window.removeEventListener("message", receive);
      for (const [key, value] of Object.entries(event.data.items)) {
        if (typeof value === "string") values.set(key, value);
      }
      resolve();
    }
    window.addEventListener("message", receive);
    parent.postMessage({ type: "mini-atoms:storage:init" }, "*");
  });
}

function write(key: string, value: string | null) {
  if (value === null) values.delete(key);
  else values.set(key, value);
  parent.postMessage({ type: "mini-atoms:storage:write", key, value }, "*");
}

export const storage = {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => write(key, value),
  removeItem: (key: string) => write(key, null),
};
