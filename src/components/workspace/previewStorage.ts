import { z } from "zod";

const write = z.strictObject({
  type: z.literal("mini-atoms:storage:write"),
  key: z.string().min(1).max(256),
  value: z.string().max(2500000).nullable(),
});
const init = z.strictObject({ type: z.literal("mini-atoms:storage:init") });
const snapshot = z.array(z.tuple([z.string(), z.string()]));

export function previewStorage(
  projectId: string,
  onError: () => void,
  historical: boolean,
) {
  const key = "mini-atoms:storage:" + projectId;
  function read() {
    try {
      return new Map(
        snapshot.parse(JSON.parse(localStorage.getItem(key) ?? "[]")),
      );
    } catch {
      onError();
      return null;
    }
  }
  const queued = new Map<string, string | null>();
  let initial: Map<string, string> | null = null;
  function save(values: Map<string, string>) {
    for (const [name, value] of queued) {
      if (value === null) values.delete(name);
      else values.set(name, value);
    }
    queued.clear();
    try {
      localStorage.setItem(key, JSON.stringify([...values]));
    } catch {
      onError();
    }
  }
  return {
    receive(
      target: Pick<Window, "postMessage">,
      data: unknown,
      pending: boolean,
    ) {
      if (pending && init.safeParse(data).success) {
        initial = read();
        queued.clear();
        target.postMessage(
          {
            type: "mini-atoms:storage:snapshot",
            items: Object.fromEntries(initial ?? []),
          },
          "*",
        );
        return;
      }
      // Both templates keep their own in-memory copy after initialization.
      // Trial writes stay in that frame, even before it reports ready.
      if (historical) return;
      const result = write.safeParse(data);
      if (!result.success) return;
      const { key: name, value } = result.data;
      queued.set(name, value);
      if (!pending) {
        const values = read();
        if (values) save(values);
      }
    },
    // Reload a hidden frame if an operation in the old app changed its inputs.
    commit() {
      if (historical || !initial) return true;
      const latest = read();
      if (!latest) return true;
      if (
        latest.size !== initial.size ||
        [...initial].some(([k, v]) => latest.get(k) !== v)
      )
        return false;
      if (queued.size) save(latest);
      return true;
    },
  };
}
