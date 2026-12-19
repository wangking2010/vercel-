/* ============================================================
   Microsoft Edge 在线语音（Read Aloud）客户端

   为什么需要自己实现：微软在 2026-10 把鉴权令牌升级到 v2
   （CS64 + 改过常数的 SHA256），旧的纯 SHA256 令牌一律 403。
   这里的实现与官方 edge-tts 7.3.x 的 drm.py 逐字节对齐，
   并用其官方向量做过回归。

   不依赖任何密钥，也不需要服务器中转：WebSocket 由浏览器直接发起。
   ============================================================ */

const TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const WIN_EPOCH = 11644473600;
const MASK = 0xFFFFFFFF;

const u = (x) => x >>> 0;

function rol16(value) {
  value = u(value);
  return u((value << 16) | (value >>> 16));
}
function rotr(value, bits) {
  return u((value >>> bits) | (value << (32 - bits)));
}

function sigma0(value) {
  return u((value >>> 7) ^ (value << 25) ^ (value >>> 18) ^ (value << 14) ^ (value >>> 3));
}
function sigma1(value) {
  return u((value >>> 17) ^ (value << 15) ^ (value >>> 19) ^ (value << 13) ^ (value >>> 10));
}

const SHA256_INITIAL = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
const SHA256_STATE = [0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a, 0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2];
const SHA256_SCHEDULE = [
  0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba, 0xa622ee8c, 0xd1dd9491, 0xc0dd25a0,
  0xf9e70ab6, 0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33, 0xd258b060, 0x72766564
];
const SHA256_ROUND_CONSTANTS = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];
const SHA256_ADJUSTMENT = 0xc9dc06a7;
const SHA256_BLOCK_CONSTANTS = SHA256_ROUND_CONSTANTS.slice(0, 14).concat([SHA256_ADJUSTMENT], SHA256_ROUND_CONSTANTS.slice(15));
const SHA256_SIGMA0_ADJUSTMENT = 0x059c0b80;
const SHA256_SIGMA1_ADJUSTMENT = 0x000b92c0;

const CS64_COEFFICIENTS = [
  [0xe82e91b1, 0xb32700d0], [0x44de24c6, 0x88dff51d], [0x3beb65bc, 0x29514038],
  [0xc89c5933, 0xb328cbdf], [0x8d1ec211, 0xd405b4d5], [0x314ef5d5, 0x26e55f3c],
  [0xe92491b1, 0x607801c6], [0xf0a5b9d5, 0x82b2c1fb], [0x06064cf3, 0xfa51a3da],
  [0xda79fa60, 0x207cc464], [0xbed20560, 0x3c3c74f3], [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1], [0xcb49e3c6, 0xc5626167]
];
const CS64_FACTOR = 0x82893933;
const CS64_ADJUSTMENT0 = 0xf2f90b1a;
const CS64_ADJUSTMENT1 = 0x0b1a0000;

function mul(a, b) {
  return u(Math.imul(u(a), u(b)));
}

/* ---------- SHA-256（改过常数） ---------- */

function compressRounds(state, words, firstRound) {
  let [a, b, c, d, e, f, g, h] = state;
  const constants = firstRound === 14 ? SHA256_BLOCK_CONSTANTS : SHA256_ROUND_CONSTANTS;
  for (let i = firstRound; i < 64; i += 1) {
    const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
    const ch = g ^ (e & (f ^ g));
    const t1 = u(u(u(h + S1) + u(ch)) + u(u(constants[i]) + u(words[i])));
    const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
    const maj = (a & b) | (c & (a | b));
    const t2 = u(u(S0) + u(maj));
    h = g;
    g = f;
    f = e;
    e = u(d + t1);
    d = c;
    c = b;
    b = a;
    a = u(t1 + t2);
  }
  return [a, b, c, d, e, f, g, h];
}

function expandSchedule(words, firstWord = 16) {
  for (let i = firstWord; i < 64; i += 1) {
    const x = words[i - 2];
    const y = words[i - 15];
    words.push(u(u(sigma1(x) + u(words[i - 7])) + u(u(sigma0(y)) + u(words[i - 16]))));
  }
}

function sha256Init(data) {
  const words = new Array(14).fill(0);
  words.push(((data[0] << 16) | (data[1] << 8) | data[2]) >>> 0);
  words.push(((data[3] << 24) | (data[4] << 16) | (data[5] << 8) | data[6]) >>> 0);

  for (let index = 16; index <= 29; index += 1) {
    let value = SHA256_SCHEDULE[index - 16];
    if (index - 2 >= 14) {
      const term = sigma1(words[index - 2]);
      value += index === 16 ? (term ^ SHA256_SIGMA1_ADJUSTMENT) : term;
    }
    if (index - 7 >= 14) value += words[index - 7];
    if (index - 15 >= 14) {
      const term = sigma0(words[index - 15]);
      value += index === 29 ? (term ^ SHA256_SIGMA0_ADJUSTMENT) : term;
    }
    words.push(u(value));
  }

  words.push(
    u(sigma1(words[28]) + words[23] + sigma0(words[15]) + words[14] + SHA256_ADJUSTMENT - SHA256_ROUND_CONSTANTS[14])
  );
  expandSchedule(words, 31);

  const working = compressRounds(SHA256_STATE, words, 14);
  return working.map((x, i) => u(x + SHA256_INITIAL[i]));
}

function sha256Digest(data) {
  if (data.length < 7) throw new Error("token 数据过短");
  const length = 57 + data.length;
  const head = Array.from(data.subarray(7));
  const padded = head.concat([0x80]);
  while (padded.length % 64 !== (55 % 64)) padded.push(0);
  // 上面只保证能放下长度字段；显式补齐到 56 mod 64
  while (padded.length % 64 !== 56) padded.push(0);

  let bitLength = length * 8;
  const lengthBytes = new Array(8);
  for (let i = 7; i >= 0; i -= 1) {
    lengthBytes[i] = bitLength & 0xff;
    bitLength = Math.floor(bitLength / 256);
  }
  const block = padded.concat(lengthBytes);

  let state = sha256Init(data.subarray(0, 7));
  for (let offset = 0; offset < block.length; offset += 64) {
    const words = [];
    for (let i = 0; i < 16; i += 1) {
      const p = offset + i * 4;
      words.push(((block[p] << 24) | (block[p + 1] << 16) | (block[p + 2] << 8) | block[p + 3]) >>> 0);
    }
    expandSchedule(words);
    const working = compressRounds(state, words, 0);
    state = working.map((x, i) => u(x + state[i]));
  }

  const out = new Uint8Array(32);
  state.forEach((word, i) => {
    out[i * 4] = (word >>> 24) & 0xff;
    out[i * 4 + 1] = (word >>> 16) & 0xff;
    out[i * 4 + 2] = (word >>> 8) & 0xff;
    out[i * 4 + 3] = word & 0xff;
  });
  return out;
}

/* ---------- CS64 ---------- */

function wordsLe4Even(bytes) {
  const padded = Array.from(bytes);
  while (padded.length % 4 !== 0) padded.push(0);
  const words = [];
  for (let i = 0; i < padded.length; i += 4) {
    words.push(((padded[i + 3] << 24) | (padded[i + 2] << 16) | (padded[i + 1] << 8) | padded[i]) >>> 0);
  }
  if (words.length % 2) words.push(0);
  return words;
}

function cs64Digest(data, digest) {
  const keyA = (((digest[3] << 24) | (digest[2] << 16) | (digest[1] << 8) | digest[0]) | 1) >>> 0;
  const keyB = (((digest[7] << 24) | (digest[6] << 16) | (digest[5] << 8) | digest[4]) | 1) >>> 0;

  const factors = [mul(keyA, CS64_FACTOR), mul(keyB, CS64_FACTOR)];
  const terms = CS64_COEFFICIENTS.map(([coefficient], index) => mul(coefficient, factors[index % 2]));
  const offsets = CS64_COEFFICIENTS.map(([, offset]) => u(offset));

  const input = new Uint8Array(data.length + 1);
  input[0] = 0;
  input.set(data, 1);

  wordsLe4Even(input).forEach((word, index) => {
    let term = mul(word, index % 2 === 0 ? keyA : keyB);
    let offset = mul(rol16(word), index % 2 === 0 ? 0xef0569fb : 0xc31713db);
    if (index === 0) {
      term = u(term + mul(CS64_ADJUSTMENT0, factors[0]));
      offset = u(offset + CS64_ADJUSTMENT1);
    }
    terms.push(term);
    offsets.push(offset);
  });

  let swapAcc = 0;
  let swapLast = 0;
  let state = 0;
  let acc = 0;

  for (let index = 0; index < terms.length; index += 2) {
    const x = terms[index];
    const y = terms[index + 1];

    let t = rol16(u(offsets[index] + x));
    let q = mul(t, 0x76f50f34);
    swapAcc = u(swapAcc + u(mul(rol16(q), 0xc3efea97) + q));

    t = rol16(u(offsets[index + 1] + y));
    q = mul(t, 0x1881ce3c);
    swapLast = u(mul(rol16(q), 0x35bd1ec9) + q);
    swapAcc = u(swapAcc + swapLast);

    state = u(mul(state, keyA) + x);
    state = mul(rol16(state), 0xcf98b111);
    state = mul(rol16(state), 0x87085b9f);
    state = mul(rol16(state), 0x12ceb96d);
    state = mul(rol16(state), 0x257e1d83);
    acc = u(acc + state);

    t = u(mul(state, keyB) + y);
    t = mul(rol16(t), 0xa27416f5);
    t = mul(rol16(t), 0xd38396ff);
    state = mul(rol16(mul(rol16(t), 0x7c932b89)), 0xbfa49f69);
    acc = u(acc + state);
  }

  return [u(swapLast ^ state), u(swapAcc ^ acc)];
}

/* ---------- 令牌 ---------- */

export function secMsGecV2(unixTimestamp) {
  let ticks = unixTimestamp === undefined ? Date.now() / 1000 : unixTimestamp;
  ticks += WIN_EPOCH;
  ticks -= ticks % 300;
  ticks *= 1e7;
  const text = `${Math.round(ticks)}${TRUSTED_CLIENT_TOKEN}`;
  const data = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) data[i] = text.charCodeAt(i) & 0xff;

  const digest = sha256Digest(data);
  const [hi, lo] = cs64Digest(data, digest);
  /* 官方按小端字节序拼接两个 32 位字 */
  const toHex = (w) =>
    [(w & 0xff), (w >>> 8) & 0xff, (w >>> 16) & 0xff, (w >>> 24) & 0xff]
      .map((b) => b.toString(16).toUpperCase().padStart(2, "0"))
      .join("");
  const sha = Array.from(digest, (b) => b.toString(16).toUpperCase().padStart(2, "0")).join("");
  return `${toHex(hi)}${toHex(lo)}-${sha}`;
}

export const EDGE_TTS_VERSION_STRING = "2-130.0.2849.68";
export const EDGE_TTS_CLIENT_TOKEN = TRUSTED_CLIENT_TOKEN;
