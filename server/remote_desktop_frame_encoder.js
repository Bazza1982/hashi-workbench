import sharp from 'sharp';

const DEFAULT_TILE_SIZE = 128;
const DEFAULT_KEYFRAME_INTERVAL_MS = 5000;
const MAX_PATCHES = 24;
const FULL_FRAME_THRESHOLD = 0.65;

function changedTile(previous, current, width, channels, left, top, tileWidth, tileHeight) {
  let changed = 0;
  let samples = 0;
  for (let y = top; y < top + tileHeight; y += 4) {
    for (let x = left; x < left + tileWidth; x += 4) {
      const offset = (y * width + x) * channels;
      const delta = Math.abs(current[offset] - previous[offset])
        + Math.abs(current[offset + 1] - previous[offset + 1])
        + Math.abs(current[offset + 2] - previous[offset + 2]);
      if (delta > 36) changed += 1;
      samples += 1;
    }
  }
  return samples > 0 && changed / samples >= 0.02;
}

function mergeDirtyTiles(dirty, columns, rows, tileSize, width, height) {
  const pending = new Set(dirty);
  const regions = [];
  while (pending.size) {
    const first = pending.values().next().value;
    pending.delete(first);
    const queue = [first];
    let minColumn = first % columns;
    let maxColumn = minColumn;
    let minRow = Math.floor(first / columns);
    let maxRow = minRow;
    while (queue.length) {
      const current = queue.pop();
      const column = current % columns;
      const row = Math.floor(current / columns);
      for (const [nextColumn, nextRow] of [[column - 1, row], [column + 1, row], [column, row - 1], [column, row + 1]]) {
        if (nextColumn < 0 || nextColumn >= columns || nextRow < 0 || nextRow >= rows) continue;
        const next = nextRow * columns + nextColumn;
        if (!pending.delete(next)) continue;
        queue.push(next);
        minColumn = Math.min(minColumn, nextColumn);
        maxColumn = Math.max(maxColumn, nextColumn);
        minRow = Math.min(minRow, nextRow);
        maxRow = Math.max(maxRow, nextRow);
      }
    }
    const left = minColumn * tileSize;
    const top = minRow * tileSize;
    regions.push({
      left,
      top,
      width: Math.min(width, (maxColumn + 1) * tileSize) - left,
      height: Math.min(height, (maxRow + 1) * tileSize) - top,
    });
  }
  return regions;
}

function jpegQuality(profile) {
  if (profile === 'economy') return 58;
  if (profile === 'standard') return 70;
  return 78;
}

export class RemoteDesktopFrameEncoder {
  constructor({ tileSize = DEFAULT_TILE_SIZE, keyframeIntervalMs = DEFAULT_KEYFRAME_INTERVAL_MS, now = Date.now, delta = true } = {}) {
    this.tileSize = tileSize;
    this.keyframeIntervalMs = keyframeIntervalMs;
    this.now = now;
    this.delta = delta;
    this.previous = null;
    this.keyframeAt = 0;
  }

  reset() {
    this.previous = null;
    this.keyframeAt = 0;
  }

  needsKeyframe(at = this.now()) {
    return !this.delta || !this.previous || at - this.keyframeAt >= this.keyframeIntervalMs;
  }

  async encode(jpeg, meta, { profile = 'standard' } = {}) {
    const decoded = await sharp(jpeg, { limitInputPixels: 1600 * 900, failOn: 'error' })
      .removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const { width, height, channels } = decoded.info;
    if (!(width > 0 && width <= 1600 && height > 0 && height <= 900) || channels < 3
        || width !== meta.width || height !== meta.height) {
      throw Object.assign(new Error('desktop_invalid_frame'), { code: 'desktop_invalid_frame', status: 502 });
    }
    const timestamp = this.now();
    const compatible = this.previous
      && this.previous.width === width
      && this.previous.height === height
      && this.previous.channels === channels
      && this.previous.viewRevision === meta.view_revision;
    const keyframeDue = this.needsKeyframe(timestamp) || !compatible;
    if (keyframeDue) {
      this.previous = { data: decoded.data, width, height, channels, viewRevision: meta.view_revision };
      this.keyframeAt = timestamp;
      return {
        header: {
          type: 'frame', protocol_version: 1, encoding: 'keyframe', meta,
          patches: [{ x: 0, y: 0, width, height, offset: 0, length: jpeg.length, mime: 'image/jpeg' }],
          payload_length: jpeg.length,
        },
        payload: Buffer.from(jpeg),
      };
    }

    const columns = Math.ceil(width / this.tileSize);
    const rows = Math.ceil(height / this.tileSize);
    const dirty = [];
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const left = column * this.tileSize;
        const top = row * this.tileSize;
        const tileWidth = Math.min(this.tileSize, width - left);
        const tileHeight = Math.min(this.tileSize, height - top);
        if (changedTile(this.previous.data, decoded.data, width, channels, left, top, tileWidth, tileHeight)) {
          dirty.push(row * columns + column);
        }
      }
    }
    this.previous = { data: decoded.data, width, height, channels, viewRevision: meta.view_revision };
    if (!dirty.length) {
      return { header: { type: 'frame', protocol_version: 1, encoding: 'unchanged', meta, patches: [], payload_length: 0 }, payload: null };
    }

    const regions = mergeDirtyTiles(dirty, columns, rows, this.tileSize, width, height);
    const dirtyArea = regions.reduce((total, region) => total + region.width * region.height, 0);
    if (regions.length > MAX_PATCHES || dirtyArea / (width * height) >= FULL_FRAME_THRESHOLD) {
      this.keyframeAt = timestamp;
      return {
        header: {
          type: 'frame', protocol_version: 1, encoding: 'keyframe', meta,
          patches: [{ x: 0, y: 0, width, height, offset: 0, length: jpeg.length, mime: 'image/jpeg' }],
          payload_length: jpeg.length,
        },
        payload: Buffer.from(jpeg),
      };
    }

    const source = sharp(decoded.data, { raw: { width, height, channels } });
    const encoded = [];
    for (const region of regions) {
      encoded.push(await source.clone().extract(region).jpeg({ quality: jpegQuality(profile), chromaSubsampling: '4:4:4' }).toBuffer());
    }
    let offset = 0;
    const patches = regions.map((region, index) => {
      const length = encoded[index].length;
      const patch = { x: region.left, y: region.top, width: region.width, height: region.height,
        offset, length, mime: 'image/jpeg' };
      offset += length;
      return patch;
    });
    return {
      header: { type: 'frame', protocol_version: 1, encoding: 'tiles', meta, patches, payload_length: offset },
      payload: Buffer.concat(encoded, offset),
    };
  }

  unchanged(meta) {
    return { header: { type: 'frame', protocol_version: 1, encoding: 'unchanged', meta, patches: [], payload_length: 0 }, payload: null };
  }
}
