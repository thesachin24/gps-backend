import net from 'net';
import logger from '../config/logger';
import { parseGpsPayload, buildGt06AckHex, buildGt06AddressResponsePacket, buildGt06CommandPacket } from './gpsPayloadParser';
import { publishGpsToMqtt } from './mqttGpsPublisher';
import {
  saveGpsLocation,
  saveHeartbeat,
  handleCommandResponse,
  handleRelayEvent,
  handleDeviceAlarm,
  handleDeviceStatus,
  handleLbsReport
} from './gpsIngestionService';
import { registerSocket, unregisterSocket } from './socketRegistry';
import { resolveCommandReply } from './commandAckWaiter';
import { getDevice } from '../dao';
import axios from 'axios';

// CRC-16/ITU (same poly as the parser — kept local so the listener has no
// circular dependency on gpsPayloadParser for the hot login-ACK path)
const crc16Itu = bytes => {
  let crc = 0xffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let j = 0; j < 8; j++) crc = crc & 1 ? (crc >> 1) ^ 0x8408 : crc >> 1;
  }
  return (~crc) & 0xffff;
};

const toBoolean = value => {
  if (value === undefined || value === null) {
    return false;
  }
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
};

const readDelimitedMessages = buffer => {
  const messages = [];
  let rest = Buffer.isBuffer(buffer) ? buffer : Buffer.from(String(buffer || ''), 'utf8');

  while (rest.length > 0) {
    if (rest.length >= 3 && rest[0] === 0x78 && rest[1] === 0x78) {
      const packetLength = rest[2] + 5;
      if (rest.length < packetLength) {
        break;
      }
      messages.push(rest.subarray(0, packetLength));
      rest = rest.subarray(packetLength);
      continue;
    }

    if (rest.length >= 4 && rest[0] === 0x79 && rest[1] === 0x79) {
      const packetLength = rest.readUInt16BE(2) + 6;
      if (rest.length < packetLength) {
        break;
      }
      messages.push(rest.subarray(0, packetLength));
      rest = rest.subarray(packetLength);
      continue;
    }

    const hashIndex = rest.indexOf(0x23); // '#'
    const newLineIndex = rest.indexOf(0x0a); // '\n'

    if (hashIndex === -1 && newLineIndex === -1) {
      break;
    }

    let delimiterIndex = -1;
    let includeHash = false;
    if (hashIndex !== -1 && (newLineIndex === -1 || hashIndex < newLineIndex)) {
      delimiterIndex = hashIndex;
      includeHash = true;
    } else {
      delimiterIndex = newLineIndex;
    }

    const message = includeHash
      ? rest.subarray(0, delimiterIndex + 1)
      : rest.subarray(0, delimiterIndex);

    if (message.length) {
      messages.push(message);
    }

    rest = rest.subarray(delimiterIndex + 1);
  }

  return { messages, rest };
};

async function getLocationReverseGeocode(latitude, longitude) {
  const empty = { location: null, address: null };
  if (!Number.isFinite(Number(latitude)) || !Number.isFinite(Number(longitude))) {
    return empty;
  }

  try {
    const response = await axios.get(
      "https://nominatim.openstreetmap.org/reverse",
      {
        params: {
          lat: latitude,
          lon: longitude,
          format: "jsonv2",
          zoom: 18,
          addressdetails: 1,
          "accept-language": "en",
        },
        headers: {
          "User-Agent": "MyApp/1.0 (gps-backend)",
        },
        timeout: 5000
      }
    );
    const data = response.data || {};
    return {
      location: data.address || null,
      address: data.display_name || null
    };
  } catch (error) {
    logger.warn(`Reverse geocode failed: ${error.message} lat=${latitude} lon=${longitude}`);
    return empty;
  }
}

const inferDeviceId = (parsed, rawMessage, socket) => {
  if (socket?._gpsDeviceId) {
    return socket._gpsDeviceId;
  }
  if (parsed?.imei) {
    return String(parsed.imei);
  }
  if (parsed?.data?.device_id) {
    return String(parsed.data.device_id);
  }
  if (parsed?.data?.imei) {
    return String(parsed.data.imei);
  }

  // Common tracker frames often include 15-digit IMEI.
  const imeiMatch = String(rawMessage).match(/\b\d{15}\b/);
  if (imeiMatch && imeiMatch[0]) {
    return imeiMatch[0];
  }

  const remoteAddress = (socket.remoteAddress || 'unknown').replace(/[:.]/g, '_');
  const remotePort = socket.remotePort || '0';
  return `tcp_${remoteAddress}_${remotePort}`;
};

const getBridgeTopic = async (deviceId, channel) => {
  const device = await getDevice({ device_id: deviceId }, ['owner_id']);
  if (!device) {
    logger.error(`Device not found: ${deviceId}`);
    return `${process.env.NODE_ENV}/gps/v1/unknown/${deviceId}/${channel}`;
  }
  // <env>/<product>/<version>/<device_id>/<channel></channel>
  const TOPICS = {
    location: `${process.env.NODE_ENV}/gps/v1/${device.owner_id}/${deviceId}/location`,
    heartbeat: `${process.env.NODE_ENV}/gps/v1/${device.owner_id}/${deviceId}/heartbeat`,
    // info: `prod/gps/v1/${deviceId}/info`
  };
  // const prefix = process.env.GPS_MQTT_BRIDGE_TOPIC_PREFIX || 'gps/bridge';
  return TOPICS[channel];
  // const TOPIC = process.env.SIM_MQTT_TOPIC || process.env.GPS_SIM_TOPIC || `gps/${deviceId}/data`;
  // return `gps/delhi-sim-001/data`;
};

const buildBridgePayload = (deviceId, parsed, locationReverseGeocode) => ({
  device_id: deviceId,
  lat: parsed?.latitude ?? null,
  gps_fixed: parsed?.courseStatusFlags?.gpsFixed ?? null,
  lng: parsed?.longitude ?? null,
  address: locationReverseGeocode?.address ?? null,
  location: locationReverseGeocode?.location ?? null,
  speed: parsed?.speed ?? null,
  heading: parsed?.heading ?? null,
  last_location_at: parsed?.timestamp || new Date().toISOString(),
  source: parsed?.protocol || 'gps_lbs'
});

// {
//   "type":"gt06_packet",
//   "header":"7878",
//   "protocolNo":19,
//   "protocol":"heartbeat",
//   "packetLength":10,
//   "infoLength":5,
//   "infoHex":"44f0038002",
//   "serialNo":48,
//   "crc":{
//      "packet":22581,
//      "calculated":22581,
//      "valid":true
//   },
//   "rawHex":"78780a1344f0038002003058350d0a",
//   "packet":{
//      "startHex":"7878",
//      "lengthHex":"0a",
//      "protocolHex":"13",
//      "infoHex":"44f0038002",
//      "serialHex":"0030",
//      "crcHex":"5835",
//      "stopHex":"0d0a"
//   },
//   "heartbeat":{
//      "messageKind":"status_keepalive",
//      "terminalInfo":68,
//      "terminalInfoDecoded":{
//         "raw":68,
//         "bits":"01000100",
//         "armed":false,
//         "ignitionOn":false,
//         "charging":true,
//         "alarmCode":0,
//         "alarmType":"normal"
//      },
//      "voltageLevel":240,
//      "batteryLevel":100,
//      "externalVoltage":12.8,
//      "gsmSignalStrength":3,
//      "gsmSignal":"good",
//      "alarmLanguage":32770,
//      "alarmByte":128,
//      "languageByte":2
//   },
//   "ackHex":"787805130030c9fb0d0a"
// }
// HBT,T1,T2# is in minutes on these trackers. HBT,1,1# means every 1 minute.
const heartbeatMinutes = () => {
  const value = Number(process.env.GPS_HEARTBEAT_MINUTES || 1);
  if (!Number.isFinite(value)) return 1;
  return Math.min(300, Math.max(1, Math.round(value)));
};

let loginCommandSerial = 1;
const nextLoginSerial = () => {
  loginCommandSerial = (loginCommandSerial % 0xffff) + 1;
  return loginCommandSerial;
};

const writeDeviceCommand = (socket, command) => {
  if (!socket || socket.destroyed || !socket.writable) return false;
  const packet = buildGt06CommandPacket(command, nextLoginSerial());
  socket.write(packet.buffer);
  return true;
};

// After login ACK: set heartbeat interval, then ask for status so the first
// heartbeat does not wait for the device default of about 3 minutes.
const scheduleLoginHeartbeatSetup = (socket, deviceId) => {
  if (!socket || !deviceId || String(deviceId).startsWith('tcp_')) return;
  const now = Date.now();
  if (socket._gpsLoginSetupFor === deviceId && now - (socket._gpsLoginSetupAt || 0) < 15000) {
    return;
  }
  socket._gpsLoginSetupFor = deviceId;
  socket._gpsLoginSetupAt = now;

  const minutes = heartbeatMinutes();
  setTimeout(() => {
    if (!writeDeviceCommand(socket, `HBT,${minutes},${minutes}#`)) return;
    logger.info(`GPS login heartbeat interval sent deviceId=${deviceId} minutes=${minutes}`);
    setTimeout(() => {
      if (!writeDeviceCommand(socket, 'STATUS#')) return;
      logger.info(`GPS login status request sent deviceId=${deviceId} cmd=STATUS#`);
      setTimeout(() => {
        if (!writeDeviceCommand(socket, 'CHECK#')) return;
        logger.info(`GPS login status request sent deviceId=${deviceId} cmd=CHECK#`);
      }, 800);
    }, 800);
  }, 800);
};

/**
 * Build MQTT heartbeat payload.
 * Use ?? (not ||) so ignition/charging false and battery 0 are preserved.
 * `fallback` = last known device_state when this packet omits a field.
 */
const buildHeartbeatPayload = (deviceId, parsed, fallback = {}) => {
  const hb = parsed?.heartbeat;
  const decoded = hb?.terminalInfoDecoded || {};
  return {
    device_id: deviceId,
    ignition: decoded.ignitionOn ?? fallback.ignition ?? null,
    battery_level: hb?.batteryLevel ?? fallback.battery_level ?? null,
    gsm_signal_strength: hb?.gsmSignalStrength ?? fallback.gsm_signal_strength ?? null,
    gsm_signal: hb?.gsmSignal ?? fallback.gsm_signal ?? null,
    last_heartbeat_at: new Date().toISOString(),
    charging: decoded.charging ?? fallback.charging ?? null,
    source: parsed?.protocol || 'heartbeat'
  };
};

class GpsTcpListener {
  constructor() {
    this.server = null;
    this.started = false;
  }

  async handleParsedMessage(socket, remote, rawMessage) {
    const parsed = parseGpsPayload(rawMessage);
    if (!parsed) return;

    if (parsed?.imei) {
      socket._gpsDeviceId = String(parsed.imei);
    }

    const deviceId = inferDeviceId(parsed, rawMessage, socket);

    // Register socket the first time we know the device ID
    if (deviceId && !deviceId.startsWith('tcp_')) {
      registerSocket(deviceId, socket);
    }

    if (parsed?.protocol === 'gps_lbs' || parsed?.protocol === 'gps_lbs_extended' || parsed?.protocol === 'gps_lbs_status') {

      // Get Location Reverse Geocode
      const { location, address } = await getLocationReverseGeocode(parsed?.latitude, parsed?.longitude) || {};

      // console.log('LOCATION REVERSE GEOCODE:', location, address);
      // Publish GPS location to MQTT bridge
      const payload = buildBridgePayload(deviceId, parsed, { location, address });
      const topic = await getBridgeTopic(deviceId, 'location');
      publishGpsToMqtt(topic, payload);
      
      // Console to Terminal - Bright Cyan Color Print
      console.log('\x1b[96m%s\x1b[0m', '--------------------------------------------------------------');
      console.log('\x1b[96m%s\x1b[0m', 'LOCATION DATA Received Device:----------->', deviceId);
      console.log('\x1b[96m%s\x1b[0m', 'Latitude:----------->', parsed?.latitude);
      console.log('\x1b[96m%s\x1b[0m', 'Longitude:----------->', parsed?.longitude);
      console.log('\x1b[96m%s\x1b[0m', 'Speed:----------->', parsed?.speed);
      console.log('\x1b[96m%s\x1b[0m', 'Heading:----------->', parsed?.heading);
      console.log('\x1b[96m%s\x1b[0m', 'Address:----------->', address);
      console.log('\x1b[96m%s\x1b[0m', 'Location:----------->', location);
      console.log('\x1b[96m%s\x1b[0m', 'LOCATION DATA Received Device:----------->', deviceId,);
      console.log('\x1b[96m%s\x1b[0m', '--------------------------------------------------------------');
      // Console to Terminal - Bright Cyan Color Print

      // Save GPS location to database
      await saveGpsLocation({
        deviceId,
        parsed,
        transport: 'tcp',
        source: parsed?.protocol === 'gps_lbs' ? 'gps_lbs' : 'gps_lbs_extended',
        metadata: parsed,
        locationReverseGeocode: { location, address }
      });
    }

    // console.log('PARSED:----------->', parsed);
    if (parsed?.protocol === 'heartbeat') {
      // Persist first so MQTT can fall back to last known battery/ignition when
      // this packet's voltage byte is undecodable (common while charging).
      const persisted = await saveHeartbeat({ deviceId, parsed });
      const payload = buildHeartbeatPayload(deviceId, parsed, {
        ignition: persisted?.ignition,
        battery_level: persisted?.battery_level,
        charging: persisted?.charging,
        gsm_signal: persisted?.gsm_signal,
        gsm_signal_strength: persisted?.gsm_signal_strength
      });
      const topic = await getBridgeTopic(deviceId, 'heartbeat');
      console.log('\x1b[33m%s\x1b[0m', 'PUBLISHING HEARTBEAT PAYLOAD:------->', payload);
      console.log('\x1b[33m%s\x1b[0m', 'TOPIC:------->', topic);
      publishGpsToMqtt(topic, payload);
    }

    const replyDeviceId = deviceId || socket._gpsDeviceId;

    // 0x15 / 0x21 command string reply → resolve sendDeviceCommand waiter
    if (parsed?.commandResponse) {
      const delivered = resolveCommandReply(replyDeviceId, parsed.commandResponse);
      if (!delivered) {
        void handleCommandResponse({ deviceId: replyDeviceId, parsed }).catch(err => {
          logger.error(`handleCommandResponse failed: ${err.message}`);
        });
      }
    }

    // 0x16 / 0x24 relay alarm can also complete a pending send
    if (parsed?.type === 'relay_event' && parsed.relayOn !== undefined && parsed.relayOn !== null) {
      const content = parsed.relayOn
        ? parsed.alarm?.alarmName || 'armed'
        : parsed.alarm?.alarmName || 'disarmed';
      const delivered = resolveCommandReply(replyDeviceId, {
        serverFlag: null,
        content,
        raw: parsed.rawHex || null
      });
      if (!delivered) {
        void handleRelayEvent({ deviceId: replyDeviceId, parsed });
      }
    } else if (parsed?.type === 'relay_event') {
      void handleRelayEvent({ deviceId: replyDeviceId, parsed });
    } else if (parsed?.type === 'device_alarm' || parsed?.alarm) {
      // Non-relay 0x16 alarms → events/notify (additive; does not touch command ACK)
      void handleDeviceAlarm({ deviceId: replyDeviceId, parsed }).catch(err => {
        logger.error(`handleDeviceAlarm failed: ${err.message}`);
      });
    }

    if (parsed?.deviceStatus) {
      void handleDeviceStatus({ deviceId, parsed });
    }

    if (parsed?.type === 'lbs_report') {
      void handleLbsReport({ deviceId, parsed });
    }

    // ET06 0x1A address query → reverse-geocode and reply with 0x97 ADDRESS packet
    if (parsed?.addressQuery) {
      try {
        const { address } = await getLocationReverseGeocode(parsed?.latitude, parsed?.longitude);
        const reply = buildGt06AddressResponsePacket({
          address:
            address ||
            (Number.isFinite(Number(parsed?.latitude))
              ? `${parsed.latitude},${parsed.longitude}`
              : 'Unknown location'),
          phoneNumber: parsed.addressQuery.phoneNumber || '',
          serial: parsed.serialNo || 1
        });
        socket.write(reply.buffer);
        logger.info(
          `Address query reply: deviceId=${replyDeviceId} phone=${parsed.addressQuery.phoneNumber || 'n/a'}`
        );
      } catch (error) {
        logger.error(`Address query reply failed: ${error.message}`);
        if (parsed?.ackHex) {
          socket.write(Buffer.from(parsed.ackHex, 'hex'));
        }
      }
    } else if (parsed?.ackHex) {
      socket.write(Buffer.from(parsed.ackHex, 'hex'));
      // logger.info(`GPS TCP ACK sent (${parsed.protocol || parsed.type}) to ${remote}`);
    }

    if (parsed?.protocol === 'login' && parsed?.imei) {
      scheduleLoginHeartbeatSetup(socket, String(parsed.imei));
    }
  }

  start() {
    if (this.started) {
      return;
    }

    if (!toBoolean(process.env.GPS_TCP_ENABLED)) {
      logger.info('GPS TCP listener is disabled. Set GPS_TCP_ENABLED=true to enable.');
      return;
    }

    const host = process.env.GPS_TCP_HOST || '0.0.0.0';
    const port = Number(process.env.GPS_TCP_PORT || 5023);

    this.server = net.createServer(socket => {
      const remote = `${socket.remoteAddress}:${socket.remotePort}`;
      socket._gpsBuffer = Buffer.alloc(0);

      logger.info(`GPS TCP client connected: ${remote}`);

      socket.on('data', chunk => {
        try {
          const hex = chunk.toString('hex');

          // console.log('RAW HEX:', hex);
        
          // Login packet — send a proper ACK with dynamically computed CRC
          // if (hex.startsWith('7878') && hex.substr(6, 2) === '01') {
          //   console.log('LOGIN PACKET RECEIVED');
        
          //   // Serial number (2 bytes before CRC)
          //   const serial = hex.substring(hex.length - 12, hex.length - 8);
        
          //   // console.log('Serial:', serial);
        
          //   // Temporary ACK
          //   const ack = Buffer.from(
          //     `78780501${serial}d9dc0d0a`,
          //     'hex'
          //   );
        
          //   socket.write(ack);
          //   logger.info(`GPS TCP login ACK sent to ${remote} serial=${serialHex}`);
          // }

          //NEW LOGIN PACKET
          // Login packet — send a proper ACK with dynamically computed CRC
          if (hex.startsWith('7878') && hex.substr(6, 2) === '01') {
            const serialHex = hex.substring(hex.length - 12, hex.length - 8);
            const serialHi = parseInt(serialHex.substring(0, 2), 16);
            const serialLo = parseInt(serialHex.substring(2, 4), 16);
            const ackBody = Buffer.from([0x05, 0x01, serialHi, serialLo]);
            const crc = crc16Itu(ackBody);
            const ack = Buffer.concat([
              Buffer.from([0x78, 0x78]),
              ackBody,
              Buffer.from([(crc >> 8) & 0xff, crc & 0xff, 0x0d, 0x0a])
            ]);
            socket.write(ack);
            logger.info(`GPS TCP login ACK sent to ${remote} serial=${serialHex}`);
          }
          //NEW LOGIN PACKET
          
          socket._gpsBuffer = Buffer.concat([socket._gpsBuffer || Buffer.alloc(0), chunk]);

          // Safety guard for malformed noisy streams.
          if (socket._gpsBuffer.length > 65535) {
            socket._gpsBuffer = socket._gpsBuffer.subarray(socket._gpsBuffer.length - 32768);
          }

          const { messages, rest } = readDelimitedMessages(socket._gpsBuffer);
          socket._gpsBuffer = rest;

          messages.forEach(rawMessage => {
            this.handleParsedMessage(socket, remote, rawMessage);
          });
        } catch (err) {
          logger.error(`GPS TCP parse error: ${err.message}`);
        }
      });

      socket.on('error', err => {
        logger.error(`GPS TCP socket error (${remote}): ${err.message}`);
      });

      socket.on('close', () => {
        logger.info(`GPS TCP client disconnected: ${remote}`);
        if (socket._gpsDeviceId) {
          unregisterSocket(socket._gpsDeviceId);
        }
      });
    });

    this.server.on('error', err => {
      logger.error(`GPS TCP server error: ${err.message}`);
    });

    this.server.listen(port, host, () => {
      this.started = true;
      logger.info(`GPS TCP listening on ${host}:${port}`);
    });
  }

  stop() {
    if (!this.server) {
      return;
    }

    this.server.close(() => {
      logger.info('GPS TCP listener stopped.');
    });

    this.server = null;
    this.started = false;
  }
}

const gpsTcpListener = new GpsTcpListener();

export const startGpsTcpListener = () => gpsTcpListener.start();
export const stopGpsTcpListener = () => gpsTcpListener.stop();

