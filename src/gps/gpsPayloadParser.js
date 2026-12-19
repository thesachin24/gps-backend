const LAT_KEYS = ['lat', 'latitude', 'gps_latitude'];
const LNG_KEYS = ['lng', 'lon', 'long', 'longitude', 'gps_longitude'];

const toNumber = value => {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
};

const readUInt24BE = (buffer, offset) => {
  if (!buffer || buffer.length < offset + 3) {
    return null;
  }
  return (buffer[offset] << 16) | (buffer[offset + 1] << 8) | buffer[offset + 2];
};

const toDecimalFromNmea = (value, hemisphere, isLatitude) => {
  if (!value || !hemisphere) {
    return null;
  }

  const raw = String(value).trim();
  const degLength = isLatitude ? 2 : 3;
  if (raw.length <= degLength) {
    return null;
  }

  const degrees = Number(raw.slice(0, degLength));
  const minutes = Number(raw.slice(degLength));
  if (!Number.isFinite(degrees) || !Number.isFinite(minutes)) {
    return null;
  }

  let decimal = degrees + minutes / 60;
  if (['S', 'W'].includes(String(hemisphere).toUpperCase())) {
    decimal *= -1;
  }
  return decimal;
};

const parseJsonPayload = raw => {
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object') {
      return null;
    }

    let latitude = null;
    let longitude = null;
    for (const key of LAT_KEYS) {
      if (key in data) {
        latitude = toNumber(data[key]);
        if (latitude !== null) {
          break;
        }
      }
    }
    for (const key of LNG_KEYS) {
      if (key in data) {
        longitude = toNumber(data[key]);
        if (longitude !== null) {
          break;
        }
      }
    }

    return {
      type: latitude !== null && longitude !== null ? 'gps_fix' : 'json',
      latitude,
      longitude,
      speed: toNumber(data.speed),
      heading: toNumber(data.heading),
      timestamp: data.timestamp || data.time || null,
      data
    };
  } catch (_err) {
    return null;
  }
};

const parseGprmcPayload = raw => {
  const line = raw.split('\n').find(item => item.startsWith('$GPRMC'));
  if (!line) {
    return null;
  }

  const parts = line.trim().split(',');
  if (parts.length < 10) {
    return null;
  }

  const latitude = toDecimalFromNmea(parts[3], parts[4], true);
  const longitude = toDecimalFromNmea(parts[5], parts[6], false);
  const speedKnots = toNumber(parts[7]);
  const speedKmph = speedKnots === null ? null : Number((speedKnots * 1.852).toFixed(2));
  const heading = toNumber(parts[8]);

  return {
    type: 'gps_fix',
    protocol: 'nmea_gprmc',
    latitude,
    longitude,
    speed: speedKmph,
    heading,
    timestamp: `${parts[9] || ''}${parts[1] || ''}`,
    raw: line
  };
};

const parseConfigCommandPayload = raw => {
  const segments = raw
    .split('#')
    .map(item => item.trim())
    .filter(Boolean);

  if (!segments.length) {
    return null;
  }

  const commands = segments
    .map(segment => segment.split(',').map(item => item.trim()))
    .filter(tokens => tokens.length > 0)
    .map(tokens => ({
      command: tokens[0],
      args: tokens.slice(1)
    }));

  if (!commands.length) {
    return null;
  }

  return {
    type: 'device_command',
    commands
  };
};

const crc16Itu = bytes => {
  let crc = 0xffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i];
    for (let j = 0; j < 8; j += 1) {
      if (crc & 1) {
        crc = (crc >> 1) ^ 0x8408;
      } else {
        crc >>= 1;
      }
    }
  }
  crc = ~crc;
  crc &= 0xffff;
  return crc;
};

/**
 * Heartbeat voltage byte (ET06 §5.3.1.15, WanWay / EV02 heartbeat).
 *
 * A) 0–6 — discrete tank level, not a voltage.
 *    0 = no power, 1 ≈ 5%, 2 ≈ 25%, 3 ≈ 50%, 4 ≈ 75%, 5 ≈ 90%, 6 = 100%
 *
 * B) 7–200 — wireless Li-ion ADC. Full charge is 0xC8 (200).
 *    Do NOT treat 7–100 as a literal percentage: byte 78 → fake "78%" while
 *    CHECK# reports Battery:3.56V (~16%). Use ADC scale instead.
 *    (199/255 was the old stuck "78%"; correct is 199/200 ≈ 100%.)
 *
 * C) 0xF0–0xFF — external power, not a percentage.
 *    High nibble 0xF is a fixed marker. The low nibble plus the first
 *    language/extension byte is voltage × 10.
 *    0xF0 + 0x80 → 0x080 → 12.8V. 0xF0 + 0x7E → 12.6V.
 */
const DISCRETE_BATTERY_TABLE = { 0: 0, 1: 5, 2: 25, 3: 50, 4: 75, 5: 90, 6: 100 };

// 12V flooded lead-acid, open-circuit. 24V packs are normalized by half.
const LEAD_ACID_SOC = [
  [11.6, 0],
  [11.8, 10],
  [11.9, 20],
  [12.0, 30],
  [12.1, 40],
  [12.2, 50],
  [12.3, 60],
  [12.4, 70],
  [12.5, 80],
  [12.6, 90],
  [12.7, 100]
];

export const batteryPercentFromExternalVolts = volts => leadAcidPercent(volts);

const leadAcidPercent = volts => {
  if (!Number.isFinite(volts)) return null;
  const normalized = volts >= 20 && volts <= 32 ? volts / 2 : volts;
  if (normalized >= 12.7) return 100;
  if (normalized <= 11.6) return 0;
  for (let i = 1; i < LEAD_ACID_SOC.length; i += 1) {
    const [v0, p0] = LEAD_ACID_SOC[i - 1];
    const [v1, p1] = LEAD_ACID_SOC[i];
    if (normalized <= v1) {
      const t = (normalized - v0) / (v1 - v0);
      return Math.round(p0 + t * (p1 - p0));
    }
  }
  return 100;
};

const decodeBattery = (level, extensionByte = null) => {
  if (level === null || level === undefined) {
    return { batteryLevel: null, batteryEncoding: null, externalVoltage: null };
  }

  // External supply. Only the heartbeat language/extension low byte carries voltage.
  if ((level & 0xf0) === 0xf0) {
    if (extensionByte === null || extensionByte === undefined) {
      return { batteryLevel: null, batteryEncoding: 'external_voltage', externalVoltage: null };
    }
    const raw = ((level & 0x0f) << 8) | (extensionByte & 0xff);
    const volts = Math.round((raw / 10) * 10) / 10;
    const inPackRange = (volts >= 10 && volts <= 16) || (volts >= 20 && volts <= 32);
    // While charging, some units report ~3–5V cell/USB rail instead of 12V pack.
    let batteryLevel = null;
    if (inPackRange) {
      batteryLevel = leadAcidPercent(volts);
    } else if (volts >= 3 && volts <= 5) {
      batteryLevel = volts >= 4.2 ? 100 : volts <= 3.3 ? 0 : Math.round(((volts - 3.3) / 0.9) * 100);
    }
    return {
      externalVoltage: volts,
      batteryLevel,
      batteryEncoding: 'external_voltage'
    };
  }

  if (level <= 6) {
    const pct = DISCRETE_BATTERY_TABLE[level];
    return {
      batteryLevel: pct !== undefined ? pct : null,
      batteryEncoding: 'discrete_level',
      externalVoltage: null
    };
  }

  // Wireless ADC above ET06 0–6 discrete range. 0xC8 (200) = 100%.
  // Mid-range bytes (e.g. 78) are ADC counts, not literal "78%".
  // Values 201–239 still clamp to 100%; 0xF0–0xFF handled above as external.
  if (level < 0xf0) {
    return {
      batteryLevel: Math.min(100, Math.round((level * 100) / 200)),
      batteryEncoding: 'liion_adc',
      externalVoltage: null
    };
  }

  return { batteryLevel: null, batteryEncoding: 'unknown', externalVoltage: null };
};

const decodeGsmSignal = level => {
  const map = {
    0: 'none',
    1: 'very_weak',
    2: 'weak',
    3: 'good',
    4: 'strong'
  };
  return map[level] || 'unknown';
};

const decodeHeartbeatAlarm = code => {
  const map = {
    0: 'normal',
    1: 'shock',
    2: 'power_cut',
    3: 'low_battery',
    4: 'sos',
    5: 'reserved',
    6: 'geofence',
    7: 'removal_or_overspeed'
  };
  return map[code] || 'unknown';
};

/**
 * Decode GT06 alarm packet (protocol 0x16).
 * Layout identical to GPS+LBS (18+ bytes) followed by:
 *   Byte 18: terminalInfo
 *   Byte 19: voltageLevel
 *   Byte 20: gsmSignalStrength
 *   Byte 21: alarmStatus  ← this is the key byte
 *   Byte 22: language
 *
 * alarmStatus values (common across GT06 variants):
 *   0x00 normal / relay released
 *   0x01 shock
 *   0x02 power cut
 *   0x03 low battery
 *   0x04 SOS
 *   0x09 armed    (RELAY,1 executed — relay on / engine cut)
 *   0x0A disarmed (RELAY,0 executed — relay off / engine restored)
 */
const decodeAlarmStatus = code => {
  const map = {
    0x00: 'normal',
    0x01: 'shock',
    0x02: 'power_cut',
    0x03: 'low_battery',
    0x04: 'sos',
    0x06: 'geofence_in',
    0x07: 'geofence_out',
    0x09: 'armed',
    0x0a: 'disarmed',
    0x0b: 'overspeed',
    0x0c: 'removal'
  };
  return map[code] || `unknown_0x${code.toString(16).padStart(2, '0')}`;
};

const decodeGt06Alarm = infoBuffer => {
  if (!infoBuffer || infoBuffer.length < 22) {
    return null;
  }
  const gps = decodeGt06GpsLbs(infoBuffer.subarray(0, Math.min(infoBuffer.length, 26)));
  const terminalInfo = infoBuffer[18];
  const voltageLevel = infoBuffer[19];
  const gsmSignalStrength = infoBuffer[20];
  const alarmStatus = infoBuffer[21];
  const alarmName = decodeAlarmStatus(alarmStatus);

  return {
    gps: gps || null,
    terminalInfo,
    terminalInfoDecoded: decodeHeartbeatTerminalInfo(terminalInfo),
    voltageLevel,
    ...decodeBattery(voltageLevel),
    gsmSignalStrength,
    gsmSignal: decodeGsmSignal(gsmSignalStrength),
    alarmStatus,
    alarmName,
    // Additive ET06 Alarm/Language decode (does not replace alarmName)
    et06AlarmLanguage: decodeEt06AlarmLanguage(alarmStatus),
    relayOn: alarmStatus === 0x09 ? true : alarmStatus === 0x0a ? false : null
  };
};

/**
 * Decode ET06 address-query request (protocol 0x1A).
 * Layout: GPS block (18+) + phone(21) + language(2)
 */
const decodeAddressQuery = infoBuffer => {
  if (!infoBuffer || infoBuffer.length < 41) {
    return null;
  }
  const gps = decodeGt06GpsLbs(infoBuffer.subarray(0, Math.min(infoBuffer.length, 26)));
  const phoneRaw = infoBuffer.subarray(18, 39).toString('ascii');
  const phoneNumber = phoneRaw.replace(/\0/g, '').trim();
  const language = infoBuffer.length >= 41 ? infoBuffer.readUInt16BE(39) : null;
  return {
    gps: gps || null,
    phoneNumber: phoneNumber || null,
    language,
    languageName: language === 0x0001 ? 'chinese' : language === 0x0002 ? 'english' : 'unknown'
  };
};

const toHexByte = value => value.toString(16).padStart(2, '0');

const decodeInformationTypeName = infoType => {
  const map = {
    0x01: 'terminal_to_server_short_message',
    0x02: 'server_to_terminal_short_message_ack',
    0x03: 'obd_data',
    0x04: 'reserved',
    0x05: 'reserved',
    0x06: 'time_sync_or_status',
    0x07: 'reserved',
    0x08: 'network_assist_data',
    0x09: 'reserved',
    0x0a: 'lbs_or_network_report'
  };
  return map[infoType] || 'unknown_information_type';
};

/**
 * Decode 3GPP PLMN identifier from 3 bytes (GSM/UMTS/LTE standard).
 * b0 = MCC d2 | MCC d1   (high nibble | low nibble)
 * b1 = MNC d3 | MCC d3   (0xF in high nibble = 2-digit MNC)
 * b2 = MNC d2 | MNC d1
 */
const decodePlmnBcd = (b0, b1, b2) => {
  const mccD1 = b0 & 0x0f;
  const mccD2 = (b0 >> 4) & 0x0f;
  const mccD3 = b1 & 0x0f;
  const mncD3raw = (b1 >> 4) & 0x0f;
  const mncD1 = b2 & 0x0f;
  const mncD2 = (b2 >> 4) & 0x0f;

  const mcc = mccD1 * 100 + mccD2 * 10 + mccD3;
  const mnc = mncD3raw === 0x0f
    ? mncD1 * 10 + mncD2
    : mncD1 * 100 + mncD2 * 10 + mncD3raw;

  // Well-known Indian carrier lookup
  const carrierMap = {
    '404-10': 'Airtel', '404-20': 'Vi (Vodafone)', '404-71': 'BSNL',
    '404-45': 'Airtel', '404-49': 'Airtel', '404-97': 'Aircel',
    '405-840': 'Jio', '405-857': 'Jio', '405-869': 'Jio',
    '405-870': 'Jio', '405-872': 'Jio', '405-875': 'Jio', '405-879': 'Jio'
  };
  const carrier = carrierMap[`${mcc}-${mnc}`] || null;

  return { mcc, mnc, carrier, valid: mcc >= 200 && mcc <= 999 };
};

const decodeInfoTransmissionPayload = (infoType, payloadBuffer) => {
  if (!payloadBuffer || !payloadBuffer.length) {
    return { payloadLength: 0 };
  }

  const payloadHex = payloadBuffer.toString('hex');
  const payload = {
    payloadLength: payloadBuffer.length,
    payloadHex,
    payloadBytes: Array.from(payloadBuffer).map(toHexByte)
  };

  // 0x0A — LBS / network assist report.
  // Each cell tower record = 9 bytes:
  //   [0-2] PLMN BCD (3GPP TS 24.008)  → MCC + MNC
  //   [3-4] LAC  (uint16 BE)
  //   [5-7] Cell ID (uint24 BE)
  //   [8]   RSSI / signal strength
  if (infoType === 0x0a && payloadBuffer.length % 9 === 0) {
    const records = [];
    for (let offset = 0; offset < payloadBuffer.length; offset += 9) {
      const plmn = decodePlmnBcd(
        payloadBuffer[offset],
        payloadBuffer[offset + 1],
        payloadBuffer[offset + 2]
      );
      const lac = payloadBuffer.readUInt16BE(offset + 3);
      const cellId = readUInt24BE(payloadBuffer, offset + 5);
      const rssi = payloadBuffer[offset + 8];
      records.push({
        index: records.length + 1,
        mcc: plmn.mcc,
        mnc: plmn.mnc,
        carrier: plmn.carrier,
        plmnValid: plmn.valid,
        lac,
        lacHex: lac.toString(16).padStart(4, '0'),
        cellId,
        cellIdHex: cellId !== null ? cellId.toString(16).padStart(6, '0') : null,
        rssi,
        rssiDbm: rssi > 0 ? -(256 - rssi) : null
      });
    }
    payload.decodedAs = 'cell_tower_records_3gpp_plmn';
    payload.cellTowers = records;
  }

  return payload;
};

const decodeHeartbeatTerminalInfo = terminalInfo => {
  // Bit layout (GT06 clones vs ET06 V1.8 §5.3.1.12):
  //   Bit 0 – defense / activated (both)
  //   Bit 1 – ACC / ignition on (both)
  //   Bit 2 – charging (both)
  //   Bits 3-5 – alarm code (both; see decodeHeartbeatAlarm)
  //   Bit 6 – GPS tracking active (both)
  //   Bit 7 – GT06 clones: GPS course valid | ET06: oil/electricity cut
  // Existing fields kept for compatibility; ET06-specific names are additive.
  const alarmCode = (terminalInfo >> 3) & 0x07;
  const bit7 = (terminalInfo & 0x80) !== 0;
  return {
    raw: terminalInfo,
    bits: terminalInfo.toString(2).padStart(8, '0'),
    armed: (terminalInfo & 0x01) !== 0,
    defenseActivated: (terminalInfo & 0x01) !== 0,
    ignitionOn: (terminalInfo & 0x02) !== 0,
    charging: (terminalInfo & 0x04) !== 0,
    alarmCode,
    alarmType: decodeHeartbeatAlarm(alarmCode),
    gpsTracking: (terminalInfo & 0x40) !== 0,
    gpsCourseValid: bit7,
    // ET06 §5.3.1.12 — bit7 oil/electricity disconnected when set
    oilElectricityCut: bit7
  };
};

/** ET06 Alarm/Language former byte (§5.3.1.17) — used by 0x16 alarm packets */
const decodeEt06AlarmLanguage = code => {
  const map = {
    0x00: 'normal',
    0x01: 'sos',
    0x02: 'power_cut',
    0x03: 'shock',
    0x04: 'fence_in',
    0x05: 'fence_out'
  };
  return map[code] || 'unknown';
};
const decodeGt06InfoTransmission = infoBuffer => {
  if (!infoBuffer || !infoBuffer.length) {
    return null;
  }

  const infoType = infoBuffer[0];
  const terminalIdHex = infoBuffer.length >= 9 ? infoBuffer.subarray(1, 9).toString('hex') : null;
  const terminalId = terminalIdHex ? terminalIdHex.replace(/^0/, '') : null;
  const payloadBuffer = infoBuffer.length > 9 ? infoBuffer.subarray(9) : Buffer.alloc(0);
  const payloadHex = payloadBuffer.length ? payloadBuffer.toString('hex') : null;

  return {
    informationType: infoType,
    informationTypeHex: toHexByte(infoType),
    informationTypeName: decodeInformationTypeName(infoType),
    terminalId,
    payloadHex,
    payload: decodeInfoTransmissionPayload(infoType, payloadBuffer)
  };
};

const decodeCourseStatusFlags = courseStatus => ({
  raw: courseStatus,
  bits: courseStatus.toString(2).padStart(16, '0'),
  realTimeGps: (courseStatus & 0x2000) !== 0,
  gpsFixed: (courseStatus & 0x1000) !== 0,
  valid: (courseStatus & 0x1000) !== 0,
  hasIgnition: (courseStatus & 0x4000) !== 0,
  ignitionOn: (courseStatus & 0x8000) !== 0,
  isWest: (courseStatus & 0x0400) === 0,
  isSouth: (courseStatus & 0x0800) !== 0
});

const toProtocolName = protocolNo => {
  const names = {
    0x01: 'login',
    0x10: 'gps',
    0x11: 'lbs',
    0x12: 'gps_lbs',
    0x13: 'heartbeat',
    0x15: 'command_response',
    0x16: 'alarm',
    0x17: 'command_response',
    0x1a: 'address_query',
    0x21: 'string_info', // ET06 / JM extended string reply (often 7979)
    0x22: 'gps_lbs_extended',
    0x24: 'gps_lbs_status',
    0x80: 'server_response',
    0x94: 'information_transmission',
    0x97: 'address_response'
  };
  return names[protocolNo] || `protocol_${protocolNo}`;
};

/**
 * Parse terminal string / command-reply info body.
 * Supports:
 *   A) ET06 0x15: [4+len][flag:4][content][lang:2?]
 *   B) ET06 0x21: [flag:4][encoding:1][content…]  (encoding 0x01=ASCII)
 */
const parseCommandResponseInfo = (infoBuffer, layout = 'len_flag_content') => {
  if (!infoBuffer || infoBuffer.length < 5) {
    return { raw: infoBuffer ? infoBuffer.toString('hex') : '' };
  }

  if (layout === 'flag_encoding_content') {
    // 0x21 observed: 00000001 01 "Restore fuel supply:Success!"
    const serverFlag = infoBuffer.subarray(0, 4).toString('hex');
    const encoding = infoBuffer[4];
    const contentBuf = infoBuffer.subarray(5);
    let content = '';
    if (encoding === 0x01) {
      content = contentBuf.toString('ascii').replace(/\0/g, '').trim();
    } else if (encoding === 0x02) {
      content = contentBuf.toString('utf16le').replace(/\0/g, '').trim();
    } else {
      // encoding byte might actually be start of ASCII
      content = infoBuffer.subarray(4).toString('ascii').replace(/\0/g, '').trim();
    }
    return {
      serverFlag,
      contentLength: contentBuf.length,
      content,
      encoding,
      raw: infoBuffer.toString('hex')
    };
  }

  // Default 0x15 layout
  const cmdInfoLen = infoBuffer[0];
  const serverFlag = infoBuffer.subarray(1, 5).toString('hex');
  const contentLen = Math.max(0, cmdInfoLen - 4);
  const contentBuf = infoBuffer.subarray(5, Math.min(5 + contentLen, infoBuffer.length));
  let content = '';
  if (contentBuf.length > 1 && contentBuf[0] === 0x01) {
    content = contentBuf.subarray(1).toString('ascii').trim();
  } else if (contentBuf.length > 2 && contentBuf[0] === 0x02) {
    content = contentBuf.subarray(1).toString('utf16le').replace(/\0/g, '').trim();
  } else {
    content = contentBuf.toString('ascii').replace(/\0/g, '').trim();
  }
  const language =
    5 + contentLen + 2 <= infoBuffer.length
      ? infoBuffer.subarray(5 + contentLen, 5 + contentLen + 2).toString('hex')
      : null;

  return {
    serverFlag,
    contentLength: contentLen,
    content,
    language,
    raw: infoBuffer.toString('hex')
  };
};

const decodeGt06DateTime = bytes => {
  if (!bytes || bytes.length < 6) {
    return null;
  }
  const year = 2000 + bytes[0];
  const month = bytes[1];
  const day = bytes[2];
  const hour = bytes[3];
  const minute = bytes[4];
  const second = bytes[5];
  const iso = new Date(Date.UTC(year, month - 1, day, hour, minute, second)).toISOString();
  return iso;
};

const decodeGt06GpsLbs = infoBuffer => {
  if (!infoBuffer || infoBuffer.length < 12) {
    return null;
  }
  const timestamp = decodeGt06DateTime(infoBuffer.subarray(0, 6));
  const gpsInfoSat = infoBuffer[6];
  const gpsInfoLength = (gpsInfoSat & 0xf0) >> 4;
  const satellites = gpsInfoSat & 0x0f;
  const rawLatitude = infoBuffer.readUInt32BE(7);
  const rawLongitude = infoBuffer.readUInt32BE(11);
  const speed = infoBuffer[15];
  const courseStatus = infoBuffer.readUInt16BE(16);
  const heading = courseStatus & 0x03ff;
  const flags = decodeCourseStatusFlags(courseStatus);

  let latitude = rawLatitude / 1800000;
  let longitude = rawLongitude / 1800000;

  const { isWest, isSouth } = flags;
  if (isSouth) {
    latitude *= -1;
  }
  if (isWest) {
    longitude *= -1;
  }

  // LBS block (when available) starts after first 18 GPS bytes.
  const lbsOffset = 18;
  const hasLbs = infoBuffer.length >= lbsOffset + 8;
  const mcc = hasLbs ? infoBuffer.readUInt16BE(lbsOffset) : null;
  const mnc = hasLbs ? infoBuffer[lbsOffset + 2] : null;
  const lac = hasLbs ? infoBuffer.readUInt16BE(lbsOffset + 3) : null;
  const cellId = hasLbs ? readUInt24BE(infoBuffer, lbsOffset + 5) : null;

  return {
    timestamp,
    satellites,
    gpsInfoLength,
    rawLatitude,
    rawLongitude,
    courseStatus,
    courseStatusFlags: flags,
    hemisphere: {
      isSouth,
      isWest
    },
    latitude: Number(latitude.toFixed(8)),
    longitude: Number(longitude.toFixed(8)),
    speedKph: speed,
    speed,
    heading,
    lbs: hasLbs
      ? {
          mcc,
          mnc,
          lac,
          cellId,
          cellIdHex: cellId !== null ? cellId.toString(16).padStart(6, '0') : null
        }
      : null
  };
};

/**
 * Decode protocol 0x24 — GPS+LBS+Status extended packet.
 * Found on many GT06 clone variants. Sent after SMS commands and on status changes.
 *
 * Layout (info buffer):
 *   [0-5]   DateTime (6 bytes)
 *   [6]     GPS info byte (hi nibble = data length, lo nibble = satellite count)
 *   [7-10]  Raw latitude  (uint32 big-endian)
 *   [11-14] Raw longitude (uint32 big-endian)
 *   [15]    Speed (km/h)
 *   [16-17] Course/status flags (uint16 big-endian)
 *   [18-25] LBS block: MCC(2), MNC(1), LAC(2), CellID(3)
 *   [26]    Terminal info byte (same bit layout as heartbeat)
 *   [27]    Voltage level
 *   [28]    GSM signal
 *   [29]    Alarm status (0x09=armed/relay_on, 0x0A=disarmed/relay_off)
 *   [30]    Language / misc
 *   [31+]   Device-specific extended bytes (varies by firmware)
 */
const decodeGt06StatusExtended = infoBuffer => {
  if (!infoBuffer || infoBuffer.length < 18) {
    return null;
  }

  const gps = decodeGt06GpsLbs(infoBuffer);

  // Status bytes start at offset 26 (after standard GPS+LBS block)
  const hasStatus = infoBuffer.length >= 31;
  let terminalInfo = null;
  let voltageLevel = null;
  let gsmSignal = null;
  let alarmStatus = null;
  let relayOn = null;

  if (hasStatus) {
    terminalInfo = infoBuffer[26];
    voltageLevel = infoBuffer[27];
    gsmSignal = infoBuffer[28];
    alarmStatus = infoBuffer[29];

    if (alarmStatus === 0x09) relayOn = true;
    else if (alarmStatus === 0x0a) relayOn = false;
    // Also check terminalInfo armed bit as fallback
    else if (relayOn === null) relayOn = (terminalInfo & 0x01) !== 0 ? true : false;
  }

  // Extended bytes beyond offset 31 — device-specific, log as hex
  const extendedHex = infoBuffer.length > 31
    ? infoBuffer.subarray(31).toString('hex')
    : null;

  return {
    ...(gps || {}),
    status: hasStatus ? {
      terminalInfo,
      terminalInfoDecoded: terminalInfo !== null ? decodeHeartbeatTerminalInfo(terminalInfo) : null,
      voltageLevel,
      ...(voltageLevel !== null
        ? decodeBattery(voltageLevel)
        : { batteryLevel: null, batteryEncoding: null, externalVoltage: null }),
      gsmSignal,
      gsmSignalDecoded: gsmSignal !== null ? decodeGsmSignal(gsmSignal) : null,
      alarmStatus,
      alarmName: alarmStatus !== null ? decodeAlarmStatus(alarmStatus) : null,
      relayOn
    } : null,
    extendedHex
  };
};

const buildGt06AckHex = (protocolNo, serialNo, header = 0x7878) => {
  const serialHi = (serialNo >> 8) & 0xff;
  const serialLo = serialNo & 0xff;
  const body = Buffer.from([0x05, protocolNo, serialHi, serialLo]); // length + protocol + serial
  const crc = crc16Itu(body);
  const crcHi = (crc >> 8) & 0xff;
  const crcLo = crc & 0xff;
  const startBytes = header === 0x7979 ? [0x79, 0x79, 0x00] : [0x78, 0x78];
  return Buffer.from([...startBytes, ...body, crcHi, crcLo, 0x0d, 0x0a]).toString('hex');
};

/**
 * Build a GT06 / ET06 server-to-device command packet (protocol 0x80).
 *
 * ET06 V1.8 appendix working example (NO language bytes before serial):
 *   78 78 [length] 80 [4+cmdLen] [serverFlag:4] [ASCII cmd…] [serial:2] [crc:2] 0D 0A
 *
 * Spec §6.1 also allows optional [lang:2] before serial — enable with { language: true }.
 *
 * @param {string} command   ASCII e.g. "DYD,000000#" / "HFYD,000000#"
 * @param {number} serial    2-byte serial number (0–65535)
 * @param {Buffer} [serverFlag]  4-byte server flag echoed back in 0x15 ACK
 * @param {{ language?: boolean }} [options]
 * @returns {{ hex: string, buffer: Buffer, serverFlagHex: string, serial: number }}
 */
export const buildGt06CommandPacket = (command, serial = 1, serverFlag = null, options = {}) => {
  // Default false — matches ET06 appendix online examples (DYD/HFYD)
  const { language = false } = options;
  const cmdBuf = Buffer.from(String(command), 'ascii');
  const flag = serverFlag && Buffer.isBuffer(serverFlag) && serverFlag.length === 4
    ? serverFlag
    : Buffer.from([0x00, 0x00, (serial >> 8) & 0xff, serial & 0xff]);

  // 0x0002 = English (only if language:true)
  const langBuf = language ? Buffer.from([0x00, 0x02]) : Buffer.alloc(0);

  // length = protocol(1) + cmdInfoLen(1) + serverFlag(4) + cmd(N) + lang(0|2) + serial(2) + crc(2)
  const lengthByte = 1 + 1 + 4 + cmdBuf.length + langBuf.length + 2 + 2;
  const serialHi = (serial >> 8) & 0xff;
  const serialLo = serial & 0xff;

  const bodyForCrc = Buffer.concat([
    Buffer.from([lengthByte, 0x80, 4 + cmdBuf.length]),
    flag,
    cmdBuf,
    langBuf,
    Buffer.from([serialHi, serialLo])
  ]);

  const crc = crc16Itu(bodyForCrc);
  const crcHi = (crc >> 8) & 0xff;
  const crcLo = crc & 0xff;

  const packet = Buffer.concat([
    Buffer.from([0x78, 0x78]),
    bodyForCrc,
    Buffer.from([crcHi, crcLo, 0x0d, 0x0a])
  ]);

  return {
    hex: packet.toString('hex'),
    buffer: packet,
    serverFlagHex: flag.toString('hex'),
    serial
  };
};

/**
 * Build ET06 English address response (protocol 0x97) for a 0x1A address query.
 * Content: ADDRESS&&<UTF-16BE address>&&<phone 21>##
 */
export const buildGt06AddressResponsePacket = ({
  address,
  phoneNumber = '',
  serial = 1,
  serverFlag = null
} = {}) => {
  const flag = serverFlag && Buffer.isBuffer(serverFlag) && serverFlag.length === 4
    ? serverFlag
    : Buffer.from([0x00, 0x00, (serial >> 8) & 0xff, serial & 0xff]);

  const phoneBuf = Buffer.alloc(21, 0);
  Buffer.from(String(phoneNumber || '').replace(/\D/g, '').slice(0, 21), 'ascii').copy(phoneBuf);

  const addressText = String(address || 'Unknown location').slice(0, 200);
  // Node has no utf16be encoding — build BE code units manually (ET06 §6.7.2)
  const addressUnicode = Buffer.alloc(addressText.length * 2);
  for (let i = 0; i < addressText.length; i++) {
    addressUnicode.writeUInt16BE(addressText.charCodeAt(i), i * 2);
  }

  const content = Buffer.concat([
    Buffer.from('ADDRESS', 'ascii'),
    Buffer.from('&&', 'ascii'),
    addressUnicode,
    Buffer.from('&&', 'ascii'),
    phoneBuf,
    Buffer.from('##', 'ascii')
  ]);

  // Length of Command (2 bytes) = serverFlag(4) + content
  const commandLength = 4 + content.length;
  const serialHi = (serial >> 8) & 0xff;
  const serialLo = serial & 0xff;

  // Data length (2 bytes) = protocol(1) + cmdLen(2) + command + serial(2) + crc(2)
  const dataLength = 1 + 2 + commandLength + 2 + 2;

  const bodyForCrc = Buffer.concat([
    Buffer.from([(dataLength >> 8) & 0xff, dataLength & 0xff, 0x97, (commandLength >> 8) & 0xff, commandLength & 0xff]),
    flag,
    content,
    Buffer.from([serialHi, serialLo])
  ]);

  const crc = crc16Itu(bodyForCrc);
  const packet = Buffer.concat([
    Buffer.from([0x78, 0x78]),
    bodyForCrc,
    Buffer.from([(crc >> 8) & 0xff, crc & 0xff, 0x0d, 0x0a])
  ]);

  return {
    hex: packet.toString('hex'),
    buffer: packet,
    serial
  };
};

const parseGt06Payload = rawBuffer => {
  if (!Buffer.isBuffer(rawBuffer) || rawBuffer.length < 10) {
    return null;
  }

  const is7878 = rawBuffer[0] === 0x78 && rawBuffer[1] === 0x78;
  const is7979 = rawBuffer[0] === 0x79 && rawBuffer[1] === 0x79;
  if (!is7878 && !is7979) {
    return null;
  }
  if (rawBuffer[rawBuffer.length - 2] !== 0x0d || rawBuffer[rawBuffer.length - 1] !== 0x0a) {
    return null;
  }

  const header = is7979 ? 0x7979 : 0x7878;
  const lengthBytes = is7979 ? 2 : 1;
  const expectedLength = is7979 ? rawBuffer.readUInt16BE(2) + 6 : rawBuffer[2] + 5;
  if (rawBuffer.length !== expectedLength) {
    return null;
  }

  const protocolIndex = 2 + lengthBytes;
  const protocolNo = rawBuffer[protocolIndex];
  const protocol = toProtocolName(protocolNo);
  const packetLength = is7979 ? rawBuffer.readUInt16BE(2) : rawBuffer[2];
  const infoLength = packetLength - 5; // packet = protocol(1) + info + serial(2) + crc(2)
  const infoStart = protocolIndex + 1;
  const infoEnd = infoStart + infoLength;
  const infoBuffer = rawBuffer.subarray(infoStart, infoEnd);
  const serialNo = rawBuffer.readUInt16BE(infoEnd);
  const crcStart = infoEnd + 2;
  const packetCrc = rawBuffer.readUInt16BE(crcStart);
  // CRC is calculated from length field through serial number for both 7878 and 7979 frames.
  const crcBody = rawBuffer.subarray(2, crcStart);
  const calculatedCrc = crc16Itu(crcBody);
  const lengthField = is7979 ? rawBuffer.subarray(2, 4) : rawBuffer.subarray(2, 3);
  const protocolField = rawBuffer.subarray(protocolIndex, protocolIndex + 1);
  const serialField = rawBuffer.subarray(infoEnd, infoEnd + 2);
  const crcField = rawBuffer.subarray(crcStart, crcStart + 2);
  const stopField = rawBuffer.subarray(rawBuffer.length - 2);
  const parsed = {
    type: 'gt06_packet',
    header: is7979 ? '7979' : '7878',
    protocolNo,
    protocol,
    packetLength,
    infoLength,
    infoHex: infoBuffer.toString('hex'),
    serialNo,
    crc: {
      packet: packetCrc,
      calculated: calculatedCrc,
      valid: packetCrc === calculatedCrc
    },
    rawHex: rawBuffer.toString('hex'),
    packet: {
      startHex: rawBuffer.subarray(0, is7979 ? 2 : 2).toString('hex'),
      lengthHex: lengthField.toString('hex'),
      protocolHex: protocolField.toString('hex'),
      infoHex: infoBuffer.toString('hex'),
      serialHex: serialField.toString('hex'),
      crcHex: crcField.toString('hex'),
      stopHex: stopField.toString('hex')
    }
  };

  if (protocolNo === 0x01 && infoBuffer.length >= 8) {
    const imeiHex = infoBuffer.subarray(0, 8).toString('hex');
    parsed.imei = imeiHex.replace(/^0/, '');
    // Some devices append terminal metadata in login packet.
    if (infoBuffer.length > 8) {
      parsed.loginInfoHex = infoBuffer.subarray(8).toString('hex');
    }
    parsed.ackHex = buildGt06AckHex(protocolNo, serialNo, header);
  } else if (protocolNo === 0x13) {
    // Heartbeat commonly carries terminal status bytes.
    if (infoBuffer.length >= 5) {
      const terminalInfo = infoBuffer[0];
      const voltageLevel = infoBuffer[1];
      const gsmSignalStrength = infoBuffer[2];
      const alarmByte = infoBuffer[3];
      const languageByte = infoBuffer[4];
      // On external power the first language/extension byte is the voltage low byte.
      const power = decodeBattery(voltageLevel, alarmByte);
      parsed.heartbeat = {
        messageKind: 'status_keepalive',
        terminalInfo,
        terminalInfoDecoded: decodeHeartbeatTerminalInfo(terminalInfo),
        voltageLevel,
        batteryLevel: power.batteryLevel,
        batteryEncoding: power.batteryEncoding,
        externalVoltage: power.externalVoltage,
        gsmSignalStrength,
        gsmSignal: decodeGsmSignal(gsmSignalStrength),
        alarmLanguage: infoBuffer.readUInt16BE(3),
        alarmByte,
        languageByte
      };
    } else if (infoBuffer.length > 0) {
      parsed.heartbeatHex = infoBuffer.toString('hex');
    }
    parsed.ackHex = buildGt06AckHex(protocolNo, serialNo, header);
  } else if (protocolNo === 0x12 || protocolNo === 0x22) {
    const gps = decodeGt06GpsLbs(infoBuffer);
    if (gps) {
      parsed.latitude = gps.latitude;
      parsed.longitude = gps.longitude;
      parsed.speedKph = gps.speedKph;
      parsed.speed = gps.speed;
      parsed.heading = gps.heading;
      parsed.timestamp = gps.timestamp;
      parsed.satellites = gps.satellites;
      parsed.gpsInfoLength = gps.gpsInfoLength;
      parsed.rawLatitude = gps.rawLatitude;
      parsed.rawLongitude = gps.rawLongitude;
      parsed.courseStatus = gps.courseStatus;
      parsed.courseStatusFlags = gps.courseStatusFlags;
      parsed.hemisphere = gps.hemisphere;
      parsed.lbs = gps.lbs;
      parsed.type = 'gps_fix';
    }
  } else if (protocolNo === 0x24) {
    const statusPkt = decodeGt06StatusExtended(infoBuffer);
    if (statusPkt) {
      parsed.timestamp = statusPkt.timestamp;
      parsed.satellites = statusPkt.satellites;
      parsed.lbs = statusPkt.lbs;
      parsed.extendedHex = statusPkt.extendedHex;

      // Only treat as GPS fix when the device actually has a satellite lock
      if (statusPkt.courseStatusFlags?.gpsFixed && statusPkt.satellites > 0) {
        parsed.latitude = statusPkt.latitude;
        parsed.longitude = statusPkt.longitude;
        parsed.speed = statusPkt.speed;
        parsed.speedKph = statusPkt.speedKph;
        parsed.heading = statusPkt.heading;
        parsed.courseStatus = statusPkt.courseStatus;
        parsed.courseStatusFlags = statusPkt.courseStatusFlags;
        parsed.hemisphere = statusPkt.hemisphere;
        parsed.type = 'gps_fix';
      }

      // Always carry the status block (relay, battery, signal)
      if (statusPkt.status) {
        parsed.deviceStatus = statusPkt.status;

        // If the status block carries a definitive relay state, surface it
        if (statusPkt.status.relayOn !== null && statusPkt.status.relayOn !== undefined) {
          parsed.relayOn = statusPkt.status.relayOn;
          if (parsed.type !== 'gps_fix') {
            parsed.type = 'relay_event';
          }
        }
      }
    }
    parsed.ackHex = buildGt06AckHex(protocolNo, serialNo, header);
  } else if (protocolNo === 0x16) {
    const alarm = decodeGt06Alarm(infoBuffer);
    // console.log('Alarm:-------->', alarm);
    if (alarm) {
      parsed.alarm = alarm;
      if (alarm.relayOn !== null) {
        parsed.relayOn = alarm.relayOn;
        parsed.type = 'relay_event';
      } else {
        parsed.type = 'device_alarm';
      }
      if (alarm.gps?.latitude && alarm.gps?.longitude) {
        parsed.latitude = alarm.gps.latitude;
        parsed.longitude = alarm.gps.longitude;
        parsed.speed = alarm.gps.speed;
        parsed.heading = alarm.gps.heading;
        parsed.timestamp = alarm.gps.timestamp;
      }
    }
    parsed.ackHex = buildGt06AckHex(protocolNo, serialNo, header);
  } else if (protocolNo === 0x1a) {
    const addressQuery = decodeAddressQuery(infoBuffer);
    if (addressQuery) {
      parsed.addressQuery = addressQuery;
      parsed.type = 'address_query';
      if (addressQuery.gps?.latitude && addressQuery.gps?.longitude) {
        parsed.latitude = addressQuery.gps.latitude;
        parsed.longitude = addressQuery.gps.longitude;
        parsed.speed = addressQuery.gps.speed;
        parsed.heading = addressQuery.gps.heading;
        parsed.timestamp = addressQuery.gps.timestamp;
      }
    }
    // Listener replies with 0x97 ADDRESS packet (not a bare ACK)
    parsed.ackHex = buildGt06AckHex(protocolNo, serialNo, header);
  } else if (protocolNo === 0x15 || protocolNo === 0x17) {
    // ET06 §6.2 — 0x15 reply: [4+len][flag:4][content][lang:2?]
    parsed.commandResponse = parseCommandResponseInfo(infoBuffer, 'len_flag_content');
    parsed.protocol = 'command_response';
    parsed.type = 'command_response';
    parsed.ackHex = buildGt06AckHex(protocolNo, serialNo, header);
  } else if (protocolNo === 0x21) {
    // ET06 extended string info (often 7979): [flag:4][encoding:1][ASCII…]
    // Example: flag=00000001 enc=01 "Restore fuel supply:Success!"
    parsed.commandResponse = parseCommandResponseInfo(infoBuffer, 'flag_encoding_content');
    parsed.protocol = 'command_response';
    parsed.type = 'command_response';
    parsed.ackHex = buildGt06AckHex(protocolNo, serialNo, header);
  } else if (protocolNo === 0x94) {
    const information = decodeGt06InfoTransmission(infoBuffer);
    if (information) {
      parsed.information = {
        messageKind: 'device_information_report',
        ...information
      };
      // If LBS cell towers came through, expose as top-level for quick access
      if (information.payload?.cellTowers?.length) {
        parsed.cellTowers = information.payload.cellTowers;
        parsed.type = 'lbs_report';
      }
    }
    parsed.ackHex = buildGt06AckHex(protocolNo, serialNo, header);
  } else {
    parsed.type = 'unknown';
    parsed.rawHex = infoBuffer.toString('hex');
    parsed.ackHex = buildGt06AckHex(protocolNo, serialNo, header);
  }

  return parsed;
};

export const parseGpsPayload = payload => {
  if (Buffer.isBuffer(payload)) {
    const gt06 = parseGt06Payload(payload);
    if (gt06) {
      return gt06;
    }
    return {
      type: 'binary',
      rawHex: payload.toString('hex')
    };
  }

  const raw = String(payload || '').trim();
  if (!raw) {
    return {
      type: 'unknown',
      raw
    };
  }

  const gprmc = parseGprmcPayload(raw);
  if (gprmc) {
    return gprmc;
  }

  const jsonPayload = parseJsonPayload(raw);
  if (jsonPayload) {
    return jsonPayload;
  }

  if (raw.includes('#') && raw.includes(',')) {
    const commandPayload = parseConfigCommandPayload(raw);
    if (commandPayload) {
      return commandPayload;
    }
  }

  return {
    type: 'raw_text',
    raw
  };
};

