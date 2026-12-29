// Some native keychains reject large values. Keep collections encrypted and
// leave legacy, single-value JSON readable without a migration on startup.
type Store = {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
};

function splitValue(value: string) {
  const parts: string[] = [];
  let start = 0;
  let offset = 0;
  let bytes = 0;
  for (const char of value) {
    const code = char.codePointAt(0)!;
    const size = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (bytes + size > 2000) {
      parts.push(value.slice(start, offset));
      start = offset;
      bytes = 0;
    }
    bytes += size;
    offset += char.length;
  }
  parts.push(value.slice(start));
  return parts;
}

function manifest(value: string | null) {
  const match = /^chunks:([ab]):(\d+)$/.exec(value ?? '');
  return match && { slot: match[1], count: Number(match[2]) };
}

export function secureCollections(store: Store) {
  // Serialize access so readers never race cleanup or a second writer.
  let pending = Promise.resolve();
  function enqueue<T>(operation: () => Promise<T>) {
    const result = pending.then(operation);
    pending = result.then(() => {}, () => {});
    return result;
  }

  function get(key: string) {
    return enqueue(async () => {
      const value = await store.getItemAsync(key);
      const current = manifest(value);
      if (!current) return value;
      const parts = await Promise.all(
        Array.from({ length: current.count }, (_, i) =>
          store.getItemAsync(`${key}.${current.slot}.${i}`)
        )
      );
      if (parts.some((part) => part === null)) {
        throw new Error('Incomplete saved collection');
      }
      return (parts as string[]).join('');
    });
  }

  async function cleanup(key: string, slot: string, count: number) {
    for (let i = 0; i < count; i++) {
      await store.deleteItemAsync(`${key}.${slot}.${i}`).catch(() => {});
    }
  }

  function set(key: string, value: string | null) {
    return enqueue(async () => {
      const current = manifest(await store.getItemAsync(key));
      const slot = current?.slot === 'a' ? 'b' : 'a';
      const parts = value === null ? [] : splitValue(value);
      if (!parts.length) {
        await store.deleteItemAsync(key);
      } else if (parts.length === 1) {
        await store.setItemAsync(key, parts[0]);
      } else {
        // Publish the new slot only after every part has been written.
        try {
          for (const [i, part] of parts.entries()) {
            await store.setItemAsync(`${key}.${slot}.${i}`, part);
          }
          await store.setItemAsync(key, `chunks:${slot}:${parts.length}`);
        } catch (error) {
          await cleanup(key, slot, parts.length);
          throw error;
        }
      }
      if (current) await cleanup(key, current.slot, current.count);
    });
  }

  return { get, set };
}
