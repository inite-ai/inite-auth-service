/**
 * RedisService as the revocation feed and the session cutoff use it, in
 * memory, with its semantics: plain keys and the change list.
 */
type Keys = { values: string };

export function memoryRedis() {
  const strings = new Map<string, string>();
  const values = new Map<string, string>();
  const order = new Map<string, number>();
  let seq = 0;
  let down = false;
  const guard = () => {
    if (down) throw new Error('redis is down');
  };
  return {
    fail: (on: boolean) => (down = on),
    wipe: () => {
      strings.clear();
      values.clear();
      order.clear();
    },
    async get(key: string) {
      guard();
      return strings.get(key) ?? null;
    },
    async set(key: string, value: string) {
      guard();
      strings.set(key, value);
    },
    async setIfAbsent(key: string, value: string) {
      guard();
      if (strings.has(key)) return false;
      strings.set(key, value);
      return true;
    },
    async changeAppend(
      _k: Keys,
      change: { member: string; nbf: number; value: Record<string, unknown> },
    ) {
      guard();
      const was = values.has(change.member)
        ? (JSON.parse(values.get(change.member)!) as { nbf: number }).nbf
        : 0;
      seq += 1;
      order.set(change.member, seq);
      values.set(
        change.member,
        JSON.stringify({ ...change.value, nbf: Math.max(was, change.nbf) }),
      );
      return seq;
    },
    async changesAfter(_k: Keys, range: { after: number; limit: number }) {
      guard();
      return [...order.entries()]
        .filter(([, s]) => s > range.after)
        .sort((a, b) => a[1] - b[1])
        .slice(0, range.limit)
        .map(([member, s]) => ({ member, seq: s, value: values.get(member) ?? null }));
    },
    async changeHas(_k: Keys, member: string) {
      return values.has(member);
    },
    async changeValue(_k: Keys, member: string) {
      guard();
      return values.get(member) ?? null;
    },
    async changeDrop(_k: Keys, members: string[]) {
      for (const m of members) {
        values.delete(m);
        order.delete(m);
      }
    },
  };
}
