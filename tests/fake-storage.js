// A stand-in for storage.local that behaves as the browsers' does: get() takes a key, a list of
// keys or null, values are copies, and everything answers later. `all` is what is stored now.
function fakeStorage(start = {}) {
  const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const s = {
    all: copy(start),
    gets: [], // the keys asked for, one list per call
    sets: [], // the values written, one object per call
    get: async (keys) => {
      const list = keys == null ? Object.keys(s.all) : [].concat(keys);
      s.gets.push(list);
      return Object.fromEntries(list.filter((k) => k in s.all).map((k) => [k, copy(s.all[k])]));
    },
    getKeys: async () => Object.keys(s.all),
    set: async (o) => {
      s.sets.push(copy(o));
      Object.assign(s.all, copy(o));
    },
    remove: async (keys) => {
      for (const k of [].concat(keys)) delete s.all[k];
    },
    // The saved answers client.js keeps for a site: address -> entry, those the page would use.
    answers: (host = 'x.brightspace.com') => {
      const pre = `bsxA:${host}:`;
      const mark = s.all[`bsxUser:${host}`]?.mark;
      return Object.fromEntries(Object.entries(s.all).filter(([k, e]) => k.startsWith(pre) && e.u === mark).map(([k, e]) => [k.slice(pre.length), e]));
    },
  };
  return s;
}
module.exports = { fakeStorage };
