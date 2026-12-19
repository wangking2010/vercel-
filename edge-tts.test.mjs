// 令牌算法对拍：向量由 edge-tts 官方实现 drm.py:generate_sec_ms_gec_v2 生成。
// 微软一旦再改算法，这里会立刻红，而不是等到线上 403 才发现。
import test from "node:test";
import assert from "node:assert/strict";
import { secMsGecV2 } from "./assets/edge-tts.js";

const vectors = [
  [1791888000, "492D7694A183A45E-56E821F95D4579C5B7C7E33DC7303FF379EC36D510213555BBBB9EB17EF15876"],
  [1700000000.5, "2CD23A2CA0B2595A-F3C846C370E05F9CC83ACC5F995C5F5D87A4D0F14CE8936A0F902E64099E38A2"],
  [1764300000, "8CB225BB916E3AD7-97BC763EB1E1D334343D0E45B4177C1E42F93E2960936CA316CF6354335A9AB5"],
  [1800000123.75, "99E54519B490BE5C-E162DB0977FBDCB9B86DD8148BF1BCDC3C0303176CE39852A42B415935C20654"],
  [1735689600, "54404AFE67C9B44A-E72E51D8B4F5F75E9A96B7E20D7877227455BC310433BD30C817CD54A1D9313E"]
];

test("Sec-MS-GEC 与官方实现逐字节一致", () => {
  for (const [t, expected] of vectors) {
    assert.equal(secMsGecV2(t), expected, "时间戳 " + t);
  }
});

test("令牌按 5 分钟窗口滚动", () => {
  assert.equal(secMsGecV2(1791888000), secMsGecV2(1791888000 + 299));
  assert.notEqual(secMsGecV2(1791888000), secMsGecV2(1791888000 + 300));
});
