import logger from '../config/logger';
import { createDeviceLocation } from '../dao/deviceLocationDao';
import { getDevice, getDeviceById, updateDevice } from '../dao/deviceDao';
import {
  createDeviceState,
  createEvent,
  createTelemetry,
  formatDateTime,
  getAllAssetGeofenceMapList,
  getDeviceState,
  getGeofencesByIds,
  updateDeviceState
} from '../dao';
import { acknowledgeDeviceCommandByFlag, createDeviceCommand } from '../dao/deviceCommandDao';
import { batteryPercentFromExternalVolts } from './gpsPayloadParser';
import { RELAY_ON_RESPONSES, RELAY_OFF_RESPONSES } from '../constants/deviceCommand';
import { EVENT, GEOFENCE_TYPE, NOTIFY } from '../constants';
import { _notify } from '../utils';

const EARTH_RADIUS_M = 6371000;

const EVENT_COPY = Object.freeze({
  [EVENT.OVERSPEED]: {
    title: 'Overspeed',
    body: 'exceeded the speed limit'
  },
  [EVENT.GEOFENCE_ENTER]: {
    title: 'Geofence Enter',
    body: 'entered a geofence'
  },
  [EVENT.GEOFENCE_EXIT]: {
    title: 'Geofence Exit',
    body: 'exited a geofence'
  },
  [EVENT.SOS]: { title: 'SOS', body: 'triggered an SOS alarm' },
  [EVENT.SHOCK]: { title: 'Shock', body: 'detected a shock alarm' },
  [EVENT.POWER_CUT]: { title: 'Power Cut', body: 'detected a power cut' },
  [EVENT.LOW_BATTERY]: { title: 'Low Battery', body: 'has a low battery' },
  [EVENT.DEVICE_GEOFENCE_IN]: { title: 'Device Fence In', body: 'entered a device geofence' },
  [EVENT.DEVICE_GEOFENCE_OUT]: { title: 'Device Fence Out', body: 'exited a device geofence' },
  [EVENT.REMOVAL]: { title: 'Removal', body: 'detected a removal alarm' }
});

const ALARM_DEDUPE_MS = 60_000;

/** Map ET06 Alarm/Language / heartbeat alarm names → EVENT (skip normal/armed/relay) */
const ALARM_NAME_TO_EVENT = Object.freeze({
  sos: EVENT.SOS,
  shock: EVENT.SHOCK,
  power_cut: EVENT.POWER_CUT,
  low_battery: EVENT.LOW_BATTERY,
  fence_in: EVENT.DEVICE_GEOFENCE_IN,
  fence_out: EVENT.DEVICE_GEOFENCE_OUT,
  geofence_in: EVENT.DEVICE_GEOFENCE_IN,
  geofence_out: EVENT.DEVICE_GEOFENCE_OUT,
  geofence: EVENT.DEVICE_GEOFENCE_IN,
  removal: EVENT.REMOVAL,
  removal_or_overspeed: EVENT.REMOVAL
});

const resolveAlarmEventType = alarm => {
  if (!alarm || (alarm.relayOn !== null && alarm.relayOn !== undefined)) {
    return null;
  }
  // Prefer ET06 Alarm/Language former-byte decode for 0x16
  const et06 = alarm.et06AlarmLanguage;
  if (et06 && et06 !== 'normal' && et06 !== 'unknown' && ALARM_NAME_TO_EVENT[et06]) {
    return ALARM_NAME_TO_EVENT[et06];
  }
  // Fall back to clone-style alarmName / heartbeat alarmType
  const name = alarm.alarmName || alarm.alarmType;
  if (name && ALARM_NAME_TO_EVENT[name]) {
    return ALARM_NAME_TO_EVENT[name];
  }
  return null;
};

// Which boundary transitions should emit events, per geofence business type.
const GEOFENCE_ALERT_RULES = Object.freeze({
  [GEOFENCE_TYPE.REGULAR_ZONE]: { enter: true, exit: true },
  [GEOFENCE_TYPE.SAFE_ZONE]: { enter: false, exit: true },
  [GEOFENCE_TYPE.NO_ENTRY_ZONE]: { enter: true, exit: false }
});

const geofenceEventCopy = (eventType, geofence) => {
  const name = geofence?.name;
  const zoneType = geofence?.type;

  if (eventType === EVENT.GEOFENCE_ENTER) {
    if (zoneType === GEOFENCE_TYPE.NO_ENTRY_ZONE) {
      return {
        title: 'No Entry Zone',
        body: name ? `entered no-entry zone "${name}"` : 'entered a no-entry zone'
      };
    }
    return {
      title: 'Geofence Enter',
      body: name ? `entered geofence "${name}"` : EVENT_COPY[EVENT.GEOFENCE_ENTER].body
    };
  }

  if (eventType === EVENT.GEOFENCE_EXIT) {
    if (zoneType === GEOFENCE_TYPE.SAFE_ZONE) {
      return {
        title: 'Safe Zone Exit',
        body: name ? `left safe zone "${name}"` : 'left a safe zone'
      };
    }
    return {
      title: 'Geofence Exit',
      body: name ? `exited geofence "${name}"` : EVENT_COPY[EVENT.GEOFENCE_EXIT].body
    };
  }

  return EVENT_COPY[eventType] || { title: eventType, body: eventType };
};

const shouldEmitGeofenceEvent = (geofenceType, transition) => {
  const rules = GEOFENCE_ALERT_RULES[geofenceType] || GEOFENCE_ALERT_RULES[GEOFENCE_TYPE.REGULAR_ZONE];
  return !!rules[transition];
};

const toRadians = deg => (deg * Math.PI) / 180;

const haversineMeters = (lat1, lon1, lat2, lon2) => {
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLon / 2) ** 2;
  return EARTH_RADIUS_M * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

const isInsideCircleGeofence = (latitude, longitude, geofence) => {
  const centerLat = Number(geofence.center_latitude);
  const centerLon = Number(geofence.center_longitude);
  const radius = Number(geofence.radius);
  if (!Number.isFinite(centerLat) || !Number.isFinite(centerLon) || !Number.isFinite(radius) || radius <= 0) {
    return false;
  }
  return haversineMeters(latitude, longitude, centerLat, centerLon) <= radius;
};

const parseDateOrFallback = (value, fallback = null) => {
  if (!value) {
    return fallback;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? fallback : parsed;
};

const isValidFix = parsed =>
  parsed?.type === 'gps_fix' &&
  Number.isFinite(parsed.latitude) &&
  Number.isFinite(parsed.longitude);

const toFixedCoordinate = value => Number(Number(value).toFixed(6));

export const saveHeartbeat = async ({ deviceId, parsed }) => {
  if (!deviceId || parsed?.protocol !== 'heartbeat' || !parsed?.heartbeat) {
    logger.info(`Heartbeat persist skipped: missing data deviceId=${deviceId || 'unknown'}`);
    return null;
  }

  const device = await getDeviceById({ device_id: deviceId, is_active: true });
  if (!device) {
    logger.info(`Skipping heartbeat persist, device not mapped for ${deviceId}`);
    return null;
  }

  try {
    const heartbeatData = {
      ...parsed.heartbeat,
      received_at: new Date().toISOString()
    };
    // console.log('HEARTBEAT DATA:----------->', heartbeatData);

    // Extract relay_status, ignition, and GPS tracking flags from terminalInfo bits
    // const relayStatus = parsed.heartbeat?.terminalInfoDecoded?.armed ?? null;
    const ignitionOn = parsed.heartbeat?.terminalInfoDecoded?.ignitionOn ?? null;
    const batteryLevel = parsed.heartbeat?.batteryLevel ?? null;
    const batteryEncoding = parsed.heartbeat?.batteryEncoding ?? null;
    const externalVoltage = parsed.heartbeat?.externalVoltage ?? null;
    const gsmSignal = parsed.heartbeat?.gsmSignal ?? null;
    const gpsTracking = parsed.heartbeat?.terminalInfoDecoded?.gpsTracking ?? null;

    // gpsCourseValid from heartbeat is advisory only — overwritten by GPS packet data
    const gpsCourseValid = parsed.heartbeat?.terminalInfoDecoded?.gpsCourseValid ?? null;
    let deviceState = await getDeviceState({ device_id: device.id });
    const ignitionState = deviceState?.ignition ?? null;
    if (!deviceState) {
      deviceState = await createDeviceState({ device_id: device.id });
    }

    // Heartbeat battery is coarse/ambiguous. CHECK#/STATUS# (volts or %) is authoritative.
    // Never let heartbeat overwrite a fresh status_reply reading.
    const statusBatteryAt = deviceState.metadata?.battery_updated_at
      ? new Date(deviceState.metadata.battery_updated_at).getTime()
      : 0;
    const batterySource = deviceState.metadata?.battery_source || '';
    const hasFreshStatusBattery =
      String(batterySource).startsWith('status_reply') &&
      Number.isFinite(statusBatteryAt) &&
      Date.now() - statusBatteryAt < 30 * 60 * 1000;
    const applyHeartbeatBattery = batteryLevel !== null && !hasFreshStatusBattery;


    const terminalDecoded = parsed.heartbeat?.terminalInfoDecoded || {};
    const oilElectricityCut = terminalDecoded.oilElectricityCut ?? null;
    const charging = terminalDecoded.charging ?? null;
    const heartbeatAlarmType = terminalDecoded.alarmType || 'normal';
    const prevHeartbeatAlarm = deviceState.metadata?.terminal?.alarm_type || 'normal';

    
    // Console to Terminal - Yellow Color Print
    console.log('\x1b[33m%s\x1b[0m', '--------------------------------------------------------------');
    console.log('\x1b[33m%s\x1b[0m', 'HEARTBEAT DATA Received Device:----------->', deviceId,);
    console.log(
      '\x1b[33m%s\x1b[0m',
      'Battery Level:------->',
      applyHeartbeatBattery ? batteryLevel : deviceState.battery_level,
      externalVoltage != null ? `(${externalVoltage}V)` : '',
      batteryEncoding ? `[${batteryEncoding}]` : '',
      !applyHeartbeatBattery && batteryLevel !== null
        ? `(heartbeat ${batteryLevel} ignored; keep status)`
        : ''
    );
    console.log('\x1b[33m%s\x1b[0m', 'Ignition:------->', ignitionOn);
    console.log('\x1b[33m%s\x1b[0m', 'GSM Signal:------->', gsmSignal);
    console.log('\x1b[33m%s\x1b[0m', 'GPS Tracking:------->', gpsTracking);
    console.log('\x1b[33m%s\x1b[0m', 'Charging:------->', charging);
    console.log('\x1b[33m%s\x1b[0m', 'HEARTBEAT DATA Received Device:----------->', deviceId,);
    console.log('\x1b[33m%s\x1b[0m', '--------------------------------------------------------------');
    // Console to Terminal - Yellow Color Print

    const nextMetadata = {
      ...(deviceState.metadata || {}),
      terminal: {
        ...(deviceState.metadata?.terminal || {}),
        charging,
        oil_electricity_cut: oilElectricityCut,
        defense_activated: terminalDecoded.defenseActivated ?? terminalDecoded.armed ?? null,
        alarm_type: heartbeatAlarmType,
        updated_at: new Date().toISOString()
      }
    };
    if (applyHeartbeatBattery) {
      nextMetadata.battery_source = batteryEncoding || 'heartbeat';
      nextMetadata.battery_updated_at = new Date().toISOString();
    }

    await updateDeviceState(deviceState, {
      heartbeat: heartbeatData,
      ...(applyHeartbeatBattery ? { battery_level: batteryLevel } : {}),
      gsm_signal: gsmSignal,
      ignition: ignitionOn,
      charging: charging,
      gps_tracking: gpsTracking,
      // Only update gps_fixed from heartbeat if no GPS packet has set it yet
      ...(deviceState.gps_fixed === null && gpsCourseValid !== null ? { gps_fixed: gpsCourseValid } : {}),
      metadata: nextMetadata,
      last_heartbeat_at: new Date(),
      updated_at: new Date()
    });
    logger.info(`Heartbeat persist success: deviceId=${deviceId} ignition=${ignitionOn} gpsTracking=${gpsTracking} gpsCourseValid=${gpsCourseValid}`);

    // Edge-trigger only when heartbeat alarm bits change into an active alarm
    if (
      heartbeatAlarmType &&
      heartbeatAlarmType !== 'normal' &&
      heartbeatAlarmType !== 'reserved' &&
      heartbeatAlarmType !== prevHeartbeatAlarm
    ) {
      void handleDeviceAlarm({
        deviceId,
        parsed: {
          alarm: {
            alarmType: heartbeatAlarmType,
            alarmName: heartbeatAlarmType,
            et06AlarmLanguage: null,
            relayOn: null,
            terminalInfoDecoded: terminalDecoded
          },
          latitude: deviceState.latitude,
          longitude: deviceState.longitude,
          source: 'heartbeat'
        }
      });
    }

    // Send push notification to the user
     console.log(ignitionOn, ignitionState, device.owner_id)
    if(ignitionOn != ignitionState) {
       //Notify User
      //  console.log(ignitionOn, deviceState.ignition)

    // IGNITION Notification Logic--------------------------------------------------
    let sendIgnitionNotification = false;
    //Check if notification is enabled for ignition state started
    if(device.notifications['IGNITION_ON'] && ignitionOn) { 
      sendIgnitionNotification = true;
    }

    //Check if notification is enabled for ignition state stopped
    if(device.notifications['IGNITION_OFF'] && !ignitionOn) {
      sendIgnitionNotification = true;
    }

    if(sendIgnitionNotification) {
    void _notify(NOTIFY.IGNITION_STATE_CHANGED, device.owner_id, {
      device_name: device.device_name,
      ignition_state: ignitionOn ? 'Started' : 'Stopped',
      vehicle_name: device.device_asset?.asset?.name,
      time: formatDateTime(new Date(), 'time'),
      device_id: device.id
    });
    }
    // IGNITION Notification Logic--------------------------------------------------
    
    // Create event for ignition state changed
    await createEvent({
      user_id: device.owner_id,
      asset_id: device.device_asset?.asset?.id || null,
      device_id: device.id,
      type: ignitionOn ? EVENT.IGNITION_ON : EVENT.IGNITION_OFF,
      latitude: deviceState.latitude,
      longitude: deviceState.longitude,
      metadata: null,
      event_at: new Date()
    });

    }
    // Send push notification to the user

    // Effective snapshot for MQTT (keep false/0; keep last battery if this packet undecoded)
    const effectiveBattery = applyHeartbeatBattery
      ? batteryLevel
      : deviceState.battery_level ?? batteryLevel;
    return {
      ...heartbeatData,
      ignition: ignitionOn,
      battery_level: effectiveBattery,
      charging,
      gsm_signal: gsmSignal,
      gsm_signal_strength: parsed.heartbeat?.gsmSignalStrength ?? null
    };
  } catch (error) {
    logger.error(`Failed to persist heartbeat for ${deviceId}: ${error.message}`);
    return null;
  }
};

const _emitDeviceEvent = async ({ type, device, asset, telemetryPayload, metadata, copy }) => {
  await createEvent({
    user_id: asset.user_id || device.owner_id,
    asset_id: asset.id,
    device_id: device.id,
    type,
    latitude: telemetryPayload.latitude,
    longitude: telemetryPayload.longitude,
    metadata: metadata || null,
    event_at: telemetryPayload.recorded_at || new Date()
  });

  const eventCopy = copy || EVENT_COPY[type] || { title: type, body: type };
  let notifyType = null;
  if(type === EVENT.OVERSPEED) {
    notifyType = NOTIFY.OVERSPEED;
  } else if(type === EVENT.GEOFENCE_ENTER) {
    notifyType = NOTIFY.GEOFENCE_ENTER;
  } else if(type === EVENT.GEOFENCE_EXIT) {
    notifyType = NOTIFY.GEOFENCE_EXIT;
  } else if (
    type === EVENT.SOS ||
    type === EVENT.SHOCK ||
    type === EVENT.POWER_CUT ||
    type === EVENT.LOW_BATTERY ||
    type === EVENT.DEVICE_GEOFENCE_IN ||
    type === EVENT.DEVICE_GEOFENCE_OUT ||
    type === EVENT.REMOVAL
  ) {
    notifyType = NOTIFY.DEVICE_ALARM;
  }
  if (!notifyType) return;
  
  //Notification Logic--------------------------------------------------
  //Check if notification is enabled for the event
  if(device.notifications[type]){
  void _notify(notifyType, device.owner_id, {
    device_name: device.device_name,
    type: type,
    event_title: eventCopy.title,
    event_body: eventCopy.body,
    vehicle_name: asset.name,
    time: formatDateTime(new Date(), 'time'),
    device_id: device.id
  });
  }
  //End of Notification Logic--------------------------------------------------

  logger.info(`Event emitted: deviceId=${device.id} type=${type}`);
};

/**
 * Edge-triggered event detection for OVERSPEED / GEOFENCE_ENTER / GEOFENCE_EXIT.
 * First GPS fix only seeds state (no events). Later fixes fire only on transitions.
 * Returns the next events snapshot to persist on device_state.metadata.events.
 */
const _captureAllEventsFromDevice = async (telemetryPayload, device, deviceState) => {
  const asset = device.device_asset?.asset;
  const emptyState = { overspeeding: false, active_geofence_ids: [] };
  const prevEvents = deviceState?.metadata?.events;

  if (!asset?.id || !Number.isFinite(Number(telemetryPayload.latitude)) || !Number.isFinite(Number(telemetryPayload.longitude))) {
    return prevEvents || emptyState;
  }

  const latitude = Number(telemetryPayload.latitude);
  const longitude = Number(telemetryPayload.longitude);
  const hasPriorEventState = prevEvents != null;
  const prevOverspeeding = !!prevEvents?.overspeeding;
  const prevGeofenceIds = new Set((prevEvents?.active_geofence_ids || []).map(Number));

  // --- OVERSPEED (asset.speed_limit) ---
  const speedLimit = Number(asset.speed_limit) || 0;
  const speed = Number(telemetryPayload.speed);
  const isOverspeeding = speedLimit > 0 && Number.isFinite(speed) && speed > speedLimit;

  // --- GEOFENCE membership (circle: center + radius metres) ---
  const maps = await getAllAssetGeofenceMapList({
    asset_id: asset.id
  });
  const mappedIds = (maps?.rows || []).map(row => row.geofence_id);
  const geofences = await getGeofencesByIds(mappedIds);

  const activeGeofenceIds = [];
  const geofenceById = new Map();
  for (const geofence of geofences) {
    geofenceById.set(Number(geofence.id), geofence);
    if (isInsideCircleGeofence(latitude, longitude, geofence)) {
      activeGeofenceIds.push(Number(geofence.id));
    }
  }
  const currentGeofenceIds = new Set(activeGeofenceIds);
  const nextState = {
    overspeeding: isOverspeeding,
    active_geofence_ids: activeGeofenceIds
  };

  // Seed-only on first observation — avoid spam after deploy / new device
  if (!hasPriorEventState) {
    return nextState;
  }

  const pending = [];

  if (isOverspeeding && !prevOverspeeding) {
    pending.push({
      type: EVENT.OVERSPEED,
      metadata: { speed, speed_limit: speedLimit }
    });
  }

  for (const geofenceId of currentGeofenceIds) {
    if (!prevGeofenceIds.has(geofenceId)) {
      const geofence = geofenceById.get(geofenceId);
      if (!shouldEmitGeofenceEvent(geofence?.type, 'enter')) continue;
      pending.push({
        type: EVENT.GEOFENCE_ENTER,
        copy: geofenceEventCopy(EVENT.GEOFENCE_ENTER, geofence),
        metadata: {
          geofence_id: geofenceId,
          geofence_name: geofence?.name || null,
          geofence_type: geofence?.type || null
        }
      });
    }
  }

  for (const geofenceId of prevGeofenceIds) {
    if (!currentGeofenceIds.has(geofenceId)) {
      const geofence = geofenceById.get(geofenceId);
      if (!shouldEmitGeofenceEvent(geofence?.type, 'exit')) continue;
      pending.push({
        type: EVENT.GEOFENCE_EXIT,
        copy: geofenceEventCopy(EVENT.GEOFENCE_EXIT, geofence),
        metadata: {
          geofence_id: geofenceId,
          geofence_name: geofence?.name || null,
          geofence_type: geofence?.type || null
        }
      });
    }
  }

  for (const event of pending) {
    await _emitDeviceEvent({
      type: event.type,
      device,
      asset,
      telemetryPayload,
      metadata: event.metadata,
      copy: event.copy
    });
  }

  return nextState;
};

export const saveGpsLocation = async ({
  deviceId,
  parsed,
  transport,
  source,
  metadata,
  locationReverseGeocode = {}
}) => {
  const { location = null, address = null } = locationReverseGeocode || {};
  if (!deviceId || !isValidFix(parsed)) {
    logger.info(`GPS persist skipped: invalid fix payload deviceId=${deviceId || 'unknown'} parsed=${JSON.stringify(parsed || {})}`);
    return null;
  }

  const device = await getDeviceById({ device_id: deviceId, is_active: true });
  if (!device) {
    logger.info(`Skipping GPS persist, device not mapped for ${deviceId}`);
    return null;
  }

  const recordedAt = parseDateOrFallback(parsed.timestamp, new Date());
  const telemetryPayload = {
    user_id: device.owner_id,
    device_id: deviceId,
    device_type: device.device_type || transport || 'gps_tracker',
    latitude: parsed.latitude,
    longitude: parsed.longitude,
    recorded_at: recordedAt,
    speed: parsed.speed !== undefined ? parsed.speed : null,
    heading: parsed.heading !== undefined ? parsed.heading : null,
    ignition: parsed.ignition !== undefined ? parsed.ignition : null,
    location: location || null,
    source: source || parsed.source || parsed.protocol || 'gps'
  };

  try {
    logger.info(`GPS persist start: ${JSON.stringify({
      deviceId,
      user_id: telemetryPayload.user_id,
      transport: transport || null,
      source: telemetryPayload.source,
      latitude: telemetryPayload.latitude,
      longitude: telemetryPayload.longitude,
      recorded_at: telemetryPayload.recorded_at,
      location: telemetryPayload.location
    })}`);

    // Create device locations
    // const location = await createDeviceLocation(locationPayload);
    const telemetryData = await createTelemetry(telemetryPayload);

    // Update hardware device
    let deviceState = await getDeviceState({ device_id: device.id });
    if (!deviceState) {
      deviceState = await createDeviceState({ device_id: device.id });
    }

    const eventState = await _captureAllEventsFromDevice(telemetryPayload, device, deviceState);

    await updateDeviceState(deviceState, {
      latitude: toFixedCoordinate(parsed.latitude),
      longitude: toFixedCoordinate(parsed.longitude),
      speed: parsed.speed !== undefined ? parsed.speed : null,
      heading: parsed.heading !== undefined ? parsed.heading : null,
      // ignition: parsed.ignition !== undefined ? parsed.ignition : null,
      gps_fixed: parsed.courseStatusFlags?.gpsFixed ?? parsed.gpsFixed ?? null,
      satellites: parsed.satellites !== undefined ? parsed.satellites : null,
      address: address || null,
      location: location || null,
      metadata: {
        ...(deviceState.metadata || {}),
        ...(metadata || { transport, parsed }),
        events: eventState
      },
      last_location_at: recordedAt,
      updated_at: new Date()
    });
    logger.info(`GPS persist success: deviceId=${deviceId} telemetryId=${telemetryData?.id || 'na'}`);
    return telemetryData;
  } catch (error) {
    logger.error(`Failed to persist GPS location for ${deviceId}: ${error.message} payload=${JSON.stringify(telemetryPayload)}`);
    return null;
  }
};

/**
 * Persist device-side alarms (0x16 / heartbeat) as events + push.
 * Does not touch relay_status or the command ACK path.
 */
export const handleDeviceAlarm = async ({ deviceId, parsed }) => {
  const alarm = parsed?.alarm;
  if (!deviceId || !alarm) return null;

  const eventType = resolveAlarmEventType(alarm);
  if (!eventType) return null;

  const device = await getDeviceById({ device_id: deviceId, is_active: true });
  if (!device) {
    logger.info(`Device alarm skipped: device not mapped for ${deviceId}`);
    return null;
  }

  const asset = device.device_asset?.asset;
  if (!asset?.id) {
    logger.info(`Device alarm skipped: no asset mapped for ${deviceId}`);
    return null;
  }

  try {
    let deviceState = await getDeviceState({ device_id: device.id });
    if (!deviceState) {
      deviceState = await createDeviceState({ device_id: device.id });
    }

    const alarmKey = `${eventType}:${alarm.alarmStatus ?? alarm.alarmType ?? alarm.alarmName}`;
    const last = deviceState.metadata?.alarms?.last;
    if (
      last?.key === alarmKey &&
      last?.at &&
      Date.now() - new Date(last.at).getTime() < ALARM_DEDUPE_MS
    ) {
      return null;
    }

    const latitude = Number.isFinite(Number(parsed.latitude))
      ? Number(parsed.latitude)
      : deviceState.latitude;
    const longitude = Number.isFinite(Number(parsed.longitude))
      ? Number(parsed.longitude)
      : deviceState.longitude;

    await _emitDeviceEvent({
      type: eventType,
      device,
      asset,
      telemetryPayload: {
        latitude,
        longitude,
        recorded_at: parseDateOrFallback(parsed.timestamp, new Date())
      },
      metadata: {
        source: parsed.source || 'alarm_packet',
        alarm_status: alarm.alarmStatus ?? null,
        alarm_name: alarm.alarmName || alarm.alarmType || null,
        et06_alarm_language: alarm.et06AlarmLanguage || null
      },
      copy: EVENT_COPY[eventType]
    });

    await updateDeviceState(deviceState, {
      metadata: {
        ...(deviceState.metadata || {}),
        alarms: {
          last: { key: alarmKey, type: eventType, at: new Date().toISOString() }
        }
      },
      updated_at: new Date()
    });

    logger.info(`Device alarm: deviceId=${deviceId} type=${eventType}`);
    return eventType;
  } catch (error) {
    logger.error(`Failed to handle device alarm for ${deviceId}: ${error.message}`);
    return null;
  }
};

/**
 * Handle a GT06 alarm packet (protocol 0x16) that carries a relay arm/disarm event.
 * This fires when RELAY,1 or RELAY,0 was sent via SMS (not via TCP).
 * Updates device_state.relay_status and logs a synthetic entry in device_commands.
 */
export const handleRelayEvent = async ({ deviceId, parsed }) => {
  if (!deviceId || parsed?.relayOn === undefined || parsed?.relayOn === null) {
    return null;
  }

  const device = await getDevice({ device_id: deviceId, is_active: true });
  if (!device) {
    logger.info(`Relay event skipped: device not mapped for ${deviceId}`);
    return null;
  }

  try {
    let deviceState = await getDeviceState({ device_id: device.id });
    if (!deviceState) {
      deviceState = await createDeviceState({ device_id: device.id });
    }

    await updateDeviceState(deviceState, {
      relay_status: parsed.relayOn,
      last_heartbeat_at: new Date(),
      updated_at: new Date()
    });

    await createDeviceCommand({
      device_id: device.id,
      device_string_id: deviceId,
      command: parsed.relayOn ? 'RELAY,1#' : 'RELAY,0#',
      status: 'acknowledged',
      server_flag: null,
      serial: null,
      response: parsed.alarm?.alarmName || (parsed.relayOn ? 'armed' : 'disarmed'),
      sent_at: new Date(),
      acked_at: new Date(),
      error: null
    });

    logger.info(`Relay event (SMS): deviceId=${deviceId} relay_on=${parsed.relayOn} alarm=${parsed.alarm?.alarmName}`);
    return parsed.relayOn;
  } catch (error) {
    logger.error(`Failed to handle relay event for ${deviceId}: ${error.message}`);
    return null;
  }
};

const gsmNameFromStatus = value => {
  const text = String(value || '').trim().toLowerCase();
  if (!text) return null;
  if (['strong', 'good', 'weak', 'very_weak', 'none'].includes(text)) return text;
  const level = Number(text);
  if (!Number.isFinite(level)) return text;
  if (level >= 20) return 'strong';
  if (level >= 12) return 'good';
  if (level >= 6) return 'weak';
  if (level > 0) return 'very_weak';
  return 'none';
};

/** Li-ion cell OCV → rough SoC when STATUS has volts but no %. */
const LIION_SOC = [
  [3.3, 0],
  [3.5, 10],
  [3.6, 20],
  [3.7, 40],
  [3.8, 55],
  [3.9, 70],
  [4.0, 85],
  [4.1, 95],
  [4.2, 100]
];

const batteryPercentFromCellVolts = volts => {
  if (!Number.isFinite(volts)) return null;
  if (volts >= 4.2) return 100;
  if (volts <= 3.3) return 0;
  for (let i = 1; i < LIION_SOC.length; i += 1) {
    const [v0, p0] = LIION_SOC[i - 1];
    const [v1, p1] = LIION_SOC[i];
    if (volts <= v1) {
      const t = (volts - v0) / (v1 - v0);
      return Math.round(p0 + t * (p1 - p0));
    }
  }
  return 100;
};

/**
 * Apply a STATUS# / CHECK# text reply to device_state.
 * Used right after login so battery and ignition are stored before the first 0x13 heartbeat.
 */
const applyStatusReply = async ({ deviceId, responseText }) => {
  const text = String(responseText || '');
  // HBT/TIMER replies contain "ACC ON" / "ACC OFF" but no battery. Do not treat them as status.
  if (/^\s*(HBT|TIMER)\b/i.test(text) || /\b(HBT|TIMER)\s+ACC\b/i.test(text)) {
    return null;
  }
  if (!/Battery|BAT\s*[:=]|Power\s*[:=]|Voltage\s*[:=]|GPRS|GSM|NW\s*Signal/i.test(text)) {
    return null;
  }

  const device = await getDevice({ device_id: deviceId, is_active: true });
  if (!device) return null;

  const acc = text.match(/\bACC\s*[:=]\s*(ON|OFF)\b/i) || text.match(/\bACC\s+(ON|OFF)\b/i);
  // Prefer device % when present ("Battery:4.00V,80%"); else estimate from volts.
  const batteryPct =
    text.match(/\bBattery\b[^;%]{0,40}?(\d{1,3})\s*%/i) ||
    text.match(/\bBAT\b[^;%]{0,40}?(\d{1,3})\s*%/i) ||
    text.match(/(\d{1,3})\s*%/);
  const powerVolts = text.match(/(?:External(?:\s*Power)?|Power|Voltage)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*V/i);
  const batteryVolts = text.match(/\b(?:Battery|BAT)\b[^;%]{0,20}?(\d+(?:\.\d+)?)\s*V/i);
  // Some firmwares say "GSM Signal Level", others "NW Signal Level"
  const gsm =
    text.match(/(?:GSM|NW)(?:\s*Signal)?(?:\s*Level)?\s*[:=]?\s*([A-Za-z]+|\d+)/i);
  const gps = text.match(/GPS\s*[:=]?\s*(ON|OFF|Fixed|Unfixed|Successful[^\s;,]*)/i);

  const ignitionOn = acc ? acc[1].toUpperCase() === 'ON' : null;
  const externalVoltage = powerVolts ? Number(powerVolts[1]) : null;
  let cellVoltage = null;
  let batteryLevel = batteryPct ? Math.min(100, Number(batteryPct[1])) : null;
  if (batteryLevel === null && externalVoltage !== null && externalVoltage >= 10) {
    batteryLevel = batteryPercentFromExternalVolts(externalVoltage);
  } else if (batteryLevel === null && batteryVolts) {
    const volts = Number(batteryVolts[1]);
    if (volts >= 10) {
      batteryLevel = batteryPercentFromExternalVolts(volts);
    } else if (volts >= 3 && volts <= 4.5) {
      // No % in reply — estimate SoC from Li-ion cell voltage (e.g. Battery:3.57V)
      cellVoltage = volts;
      batteryLevel = batteryPercentFromCellVolts(volts);
    }
  } else if (batteryVolts) {
    const volts = Number(batteryVolts[1]);
    if (volts >= 3 && volts <= 4.5) cellVoltage = volts;
  }

  // A status reply with no battery reading must not print or store a null level.
  if (batteryLevel === null && ignitionOn === null && externalVoltage === null) {
    return null;
  }

  const gsmSignal = gsm ? gsmNameFromStatus(gsm[1]) : null;
  const gpsTracking = gps ? !/^(OFF|UNFIXED)$/i.test(gps[1]) : null;

  let deviceState = await getDeviceState({ device_id: device.id });
  if (!deviceState) {
    deviceState = await createDeviceState({ device_id: device.id });
  }

  const updates = {
    updated_at: new Date(),
    heartbeat: {
      ...(deviceState.heartbeat || {}),
      statusReply: text,
      received_at: new Date().toISOString()
    }
  };
  if (ignitionOn !== null) updates.ignition = ignitionOn;
  if (batteryLevel !== null) updates.battery_level = batteryLevel;
  if (gsmSignal) updates.gsm_signal = gsmSignal;
  if (gpsTracking !== null) updates.gps_tracking = gpsTracking;

  const meta = { ...(deviceState.metadata || {}) };
  if (externalVoltage !== null) meta.external_voltage = externalVoltage;
  if (cellVoltage !== null) meta.battery_voltage = cellVoltage;
  if (batteryLevel !== null) {
    meta.battery_source = batteryPct ? 'status_reply_pct' : 'status_reply_voltage';
    meta.battery_updated_at = new Date().toISOString();
  }
  if (externalVoltage !== null || cellVoltage !== null || batteryLevel !== null) {
    updates.metadata = meta;
  }

  await updateDeviceState(deviceState, updates);

  if (batteryLevel === null) {
    logger.info(`Login status applied without battery: deviceId=${deviceId} reply="${text}"`);
    return updates;
  }

  console.log('\x1b[33m%s\x1b[0m', '--------------------------------------------------------------');
  console.log('\x1b[33m%s\x1b[0m', 'STATUS REPLY Applied Device:----------->', deviceId);
  console.log(
    '\x1b[33m%s\x1b[0m',
    'Battery Level:------->',
    batteryLevel,
    externalVoltage != null ? `(${externalVoltage}V)` : ''
  );
  console.log(
    '\x1b[33m%s\x1b[0m',
    'Ignition:------->',
    ignitionOn !== null ? ignitionOn : deviceState.ignition,
    ignitionOn === null ? '(unchanged)' : ''
  );
  console.log('\x1b[33m%s\x1b[0m', 'GSM Signal:------->', gsmSignal);
  console.log('\x1b[33m%s\x1b[0m', 'GPS Tracking:------->', gpsTracking);
  console.log('\x1b[33m%s\x1b[0m', 'Status Reply:------->', text);
  console.log('\x1b[33m%s\x1b[0m', '--------------------------------------------------------------');

  logger.info(`Login status applied: deviceId=${deviceId} battery=${batteryLevel} ignition=${ignitionOn}`);
  return updates;
};

/**
 * Handle a GT06 command response (protocol 0x17).
 * Updates device_commands → status=acknowledged + stores device response text.
 * Also syncs device_state.relay_status when the response indicates relay state.
 */
export const handleCommandResponse = async ({ deviceId, parsed }) => {
  const { serverFlag, content } = parsed?.commandResponse || {};
  if (!deviceId || (!serverFlag && !content && !parsed?.commandResponse?.raw)) {
    return null;
  }

  try {
    const responseText = content || parsed?.commandResponse?.raw || '';
    const record = await acknowledgeDeviceCommandByFlag(deviceId, serverFlag, responseText);

    if (record) {
      logger.info(
        `Command ack: deviceId=${deviceId} id=${record.id} flag=${serverFlag} status=acknowledged response="${responseText}"`
      );
    } else {
      logger.info(`Command ack: no open command for deviceId=${deviceId} flag=${serverFlag}`);
    }

    // STATUS# / CHECK# reply after login carries the same fields as a heartbeat.
    if (responseText) {
      await applyStatusReply({ deviceId, responseText });
    }

    // Sync relay from device response text when recognizable.
    // HBT replies contain "ACC ON" / "ACC OFF" and are not relay results.
    if (responseText && !/^\s*(HBT|TIMER)\b/i.test(String(responseText)) && !/\b(HBT|TIMER)\s+ACC\b/i.test(String(responseText))) {
      const lower = String(responseText).toLowerCase();
      const isRelayOn = RELAY_ON_RESPONSES.some(r => lower.includes(r));
      const isRelayOff = RELAY_OFF_RESPONSES.some(r => lower.includes(r));

      if (isRelayOn || isRelayOff) {
        const device = await getDevice({ device_id: deviceId, is_active: true });
        if (device) {
          let deviceState = await getDeviceState({ device_id: device.id });
          if (!deviceState) {
            deviceState = await createDeviceState({ device_id: device.id });
          }
          await updateDeviceState(deviceState, {
            relay_status: isRelayOn,
            updated_at: new Date()
          });
          logger.info(`Relay state updated from 0x17 response: deviceId=${deviceId} relay_on=${isRelayOn}`);
        }
      }
    }

    return record;
  } catch (error) {
    logger.error(`Failed to ack command for ${deviceId}: ${error.message}`);
    return null;
  }
};

/**
 * Handle the deviceStatus block from a 0x24 status-extended packet.
 * Updates relay_status, ignition, battery and signal in device_state.
 */
export const handleDeviceStatus = async ({ deviceId, parsed }) => {
  const status = parsed?.deviceStatus;
  if (!deviceId || !status) return null;

  const device = await getDevice({ device_id: deviceId, is_active: true });
  if (!device) return null;

  try {
    let deviceState = await getDeviceState({ device_id: device.id });
    if (!deviceState) deviceState = await createDeviceState({ device_id: device.id });

    const updates = { updated_at: new Date() };

    if (status.relayOn !== null && status.relayOn !== undefined) {
      updates.relay_status = status.relayOn;
    }
    if (status.terminalInfoDecoded?.ignitionOn !== undefined) {
      updates.ignition = status.terminalInfoDecoded.ignitionOn;
    }
    if (status.terminalInfoDecoded?.charging !== undefined) {
      updates.charging = status.terminalInfoDecoded.charging;
    }

    await updateDeviceState(deviceState, updates);

    logger.info(`0x24 status: deviceId=${deviceId} relay=${status.relayOn} ignition=${status.terminalInfoDecoded?.ignitionOn} alarm=${status.alarmName}`);
    return updates;
  } catch (error) {
    logger.error(`handleDeviceStatus failed for ${deviceId}: ${error.message}`);
    return null;
  }
};

/**
 * Handle a 0x94 / type 0x0A LBS report (cell tower data without GPS fix).
 * Stores the cell tower list in device_state.metadata for later geolocation lookup.
 */
export const handleLbsReport = async ({ deviceId, parsed }) => {
  const cellTowers = parsed?.cellTowers;
  if (!deviceId || !cellTowers?.length) return null;

  const device = await getDevice({ device_id: deviceId, is_active: true });
  if (!device) return null;

  try {
    let deviceState = await getDeviceState({ device_id: device.id });
    if (!deviceState) deviceState = await createDeviceState({ device_id: device.id });

    const validTowers = cellTowers.filter(t => t.plmnValid);
    await updateDeviceState(deviceState, {
      metadata: {
        ...(deviceState.metadata || {}),
        lbs: {
          cellTowers,
          validTowers,
          primaryCarrier: validTowers[0]?.carrier || null,
          reportedAt: new Date().toISOString()
        }
      },
      updated_at: new Date()
    });

    const summary = validTowers
      .map(t => `${t.carrier || `MCC${t.mcc}/MNC${t.mnc}`} LAC=${t.lac} CID=${t.cellId}`)
      .join(' | ');
    logger.info(`LBS report: deviceId=${deviceId} towers=${cellTowers.length} valid=${validTowers.length} ${summary}`);
    return cellTowers;
  } catch (error) {
    logger.error(`handleLbsReport failed for ${deviceId}: ${error.message}`);
    return null;
  }
};
