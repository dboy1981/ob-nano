// Pure, zero-dependency frame-to-frame lookdev & A/B quantitative comparison.
// Operates on equal-sized RGB24 buffers (e.g. 160x160 patches from ob_frame pair mode)
// to report structural similarity, brightness/contrast delta, RGB cast, and changed area.

const C1 = (0.01 * 255) ** 2; // 6.5025
const C2 = (0.03 * 255) ** 2; // 58.5225
const BLOCK_GRID = 8;
const BLOCK_CHANGE_MAD = 12;

const round = (n, digits = 2) => Number(Number(n).toFixed(digits));

export function compareRgbFrames(bufA, bufB, side = 160) {
  const nSide = Math.max(8, Math.floor(Number(side) || 160));
  const pixels = nSide * nSide;
  const expected = pixels * 3;
  if (!bufA || !bufB || bufA.length < expected || bufB.length < expected) return null;

  const lumaA = new Float64Array(pixels);
  const lumaB = new Float64Array(pixels);
  let sumRA = 0, sumGA = 0, sumBA = 0;
  let sumRB = 0, sumGB = 0, sumBB = 0;
  let sumLA = 0, sumLB = 0;
  let absRgbSum = 0;

  for (let p = 0; p < pixels; p++) {
    const o = p * 3;
    const rA = bufA[o], gA = bufA[o + 1], bA = bufA[o + 2];
    const rB = bufB[o], gB = bufB[o + 1], bB = bufB[o + 2];
    sumRA += rA; sumGA += gA; sumBA += bA;
    sumRB += rB; sumGB += gB; sumBB += bB;
    absRgbSum += Math.abs(rB - rA) + Math.abs(gB - gA) + Math.abs(bB - bA);
    const yA = 0.299 * rA + 0.587 * gA + 0.114 * bA;
    const yB = 0.299 * rB + 0.587 * gB + 0.114 * bB;
    lumaA[p] = yA;
    lumaB[p] = yB;
    sumLA += yA;
    sumLB += yB;
  }

  const meanLA = sumLA / pixels;
  const meanLB = sumLB / pixels;
  let varTotalA = 0, varTotalB = 0;
  for (let p = 0; p < pixels; p++) {
    const dA = lumaA[p] - meanLA;
    const dB = lumaB[p] - meanLB;
    varTotalA += dA * dA;
    varTotalB += dB * dB;
  }
  const stdA = Math.sqrt(varTotalA / pixels);
  const stdB = Math.sqrt(varTotalB / pixels);

  // Spatial 8x8 block SSIM and changed-block ratio.
  let ssimSum = 0;
  let blockCount = 0;
  let changedBlocks = 0;
  for (let gy = 0; gy < BLOCK_GRID; gy++) {
    const y0 = Math.floor((gy * nSide) / BLOCK_GRID);
    const y1 = Math.floor(((gy + 1) * nSide) / BLOCK_GRID);
    for (let gx = 0; gx < BLOCK_GRID; gx++) {
      const x0 = Math.floor((gx * nSide) / BLOCK_GRID);
      const x1 = Math.floor(((gx + 1) * nSide) / BLOCK_GRID);
      const count = (y1 - y0) * (x1 - x0);
      if (count <= 0) continue;
      let mA = 0, mB = 0, blockAbs = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const p = y * nSide + x;
          mA += lumaA[p];
          mB += lumaB[p];
          const o = p * 3;
          blockAbs += Math.abs(bufB[o] - bufA[o]) + Math.abs(bufB[o + 1] - bufA[o + 1]) + Math.abs(bufB[o + 2] - bufA[o + 2]);
        }
      }
      mA /= count;
      mB /= count;
      let vA = 0, vB = 0, cov = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const p = y * nSide + x;
          const dA = lumaA[p] - mA;
          const dB = lumaB[p] - mB;
          vA += dA * dA;
          vB += dB * dB;
          cov += dA * dB;
        }
      }
      vA /= count;
      vB /= count;
      cov /= count;
      const num = (2 * mA * mB + C1) * (2 * cov + C2);
      const den = (mA * mA + mB * mB + C1) * (vA + vB + C2);
      ssimSum += den > 0 ? Math.max(0, Math.min(1, num / den)) : 1;
      if (blockAbs / (count * 3) >= BLOCK_CHANGE_MAD) changedBlocks++;
      blockCount++;
    }
  }

  const similarity = round(blockCount > 0 ? ssimSum / blockCount : 1, 3);
  const meanAbsDiff = round(absRgbSum / expected, 2);
  const lumaDelta = round(meanLB - meanLA, 1);
  const contrastRatio = stdA > 2 ? round(stdB / stdA, 2) : (stdB <= 2 ? 1 : null);
  const dR = (sumRB - sumRA) / pixels;
  const dG = (sumGB - sumGA) / pixels;
  const dB = (sumBB - sumBA) / pixels;
  const rgbShift = [round(dR, 1), round(dG, 1), round(dB, 1)];
  const changedRatio = round(blockCount > 0 ? changedBlocks / blockCount : 0, 3);

  const hints = [];
  if (Math.abs(lumaDelta) >= 14) {
    hints.push(`右侧画面整体${lumaDelta > 0 ? '偏亮' : '偏暗'}（ΔY ${lumaDelta > 0 ? '+' : ''}${lumaDelta}）`);
  }
  if (contrastRatio != null && contrastRatio <= 0.72) {
    hints.push(`右侧画面反差偏平（contrastRatio ${contrastRatio}）`);
  } else if (contrastRatio != null && contrastRatio >= 1.38) {
    hints.push(`右侧画面反差偏硬（contrastRatio ${contrastRatio}）`);
  }
  const dAvg = (dR + dG + dB) / 3;
  const rel = [dR - dAvg, dG - dAvg, dB - dAvg];
  const maxRel = Math.max(...rel.map(Math.abs));
  if (maxRel >= 10) {
    const cast = rel[0] === maxRel || (rel[0] > 0 && rel[0] >= rel[1] && rel[0] >= rel[2])
      ? '偏暖/偏红'
      : (rel[2] > 0 && rel[2] >= rel[1] ? '偏冷/偏蓝' : (rel[1] > 0 ? '偏绿' : '偏洋红'));
    hints.push(`右侧存在色偏（${cast}，RGB Δ=[${rgbShift.join(', ')}]）`);
  }
  if (similarity < 0.65) {
    hints.push(`构图或主体形态差异较大（similarity ${similarity}）`);
  }

  return {
    similarity,
    meanAbsDiff,
    lumaDelta,
    contrastRatio,
    rgbShift,
    changedRatio,
    ...(hints.length ? { hints } : {})
  };
}
