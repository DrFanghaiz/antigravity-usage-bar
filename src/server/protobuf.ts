export type ProtoValue = number | Uint8Array;
export type ProtoMap = Map<number, ProtoValue[]>;

export function decodeProtoFields(bytes: Uint8Array | Buffer | null | undefined): ProtoMap {
  const data = bytes ? Buffer.from(bytes) : Buffer.alloc(0);
  const result: ProtoMap = new Map();
  let offset = 0;

  const readVarint = (): bigint => {
    let value = 0n;
    for (let shift = 0n; shift < 70n && offset < data.length; shift += 7n) {
      const byte = data[offset++];
      value |= BigInt(byte & 127) << shift;
      if ((byte & 128) === 0) return value;
    }
    throw new Error('Invalid protobuf varint');
  };

  while (offset < data.length) {
    const key = Number(readVarint());
    const fieldNumber = key >>> 3;
    const wire = key & 7;
    if (!fieldNumber) throw new Error('Invalid protobuf field');

    let value: ProtoValue;
    if (wire === 0) {
      value = Number(BigInt.asIntN(64, readVarint()));
    } else if (wire === 1 || wire === 2 || wire === 5) {
      const length = wire === 2 ? Number(readVarint()) : wire === 1 ? 8 : 4;
      if (length < 0 || offset + length > data.length) {
        throw new Error('Truncated protobuf payload');
      }
      value = data.subarray(offset, offset + length);
      offset += length;
    } else {
      throw new Error(`Unsupported protobuf wire type: ${wire}`);
    }

    const list = result.get(fieldNumber);
    if (list) list.push(value);
    else result.set(fieldNumber, [value]);
  }

  return result;
}

export function protoFirstNumber(map: ProtoMap, field: number, fallback = 0): number {
  const val = map.get(field)?.[0];
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

export function protoFirstBytes(map: ProtoMap, field: number): Uint8Array | null {
  const val = map.get(field)?.[0];
  return val instanceof Uint8Array ? val : null;
}

export function protoNested(map: ProtoMap, field: number): ProtoMap {
  return decodeProtoFields(protoFirstBytes(map, field));
}

export function protoString(map: ProtoMap, field: number): string {
  const bytes = protoFirstBytes(map, field);
  return bytes ? Buffer.from(bytes).toString('utf8') : '';
}

export function protoMilliseconds(bytes: Uint8Array | null): number | null {
  if (!bytes) return null;
  const map = decodeProtoFields(bytes);
  const sec = protoFirstNumber(map, 1, 0);
  const nano = protoFirstNumber(map, 2, 0);
  const ms = sec * 1000 + nano / 1e6;
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}
