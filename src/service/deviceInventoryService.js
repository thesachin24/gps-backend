import Sequelize from 'sequelize';
import { MESSAGE_CONSTANTS, NOT_FOUND, SERVER_ERROR, OFFSET, PAGE_LIMIT, BAD_REQUEST, HOLDER_TYPE } from '../constants';
import { CustomError } from '../utils';
import {
  createDeviceInventory,
  getDeviceInventoryList,
  deleteDeviceInventory,
  getDeviceInventory,
  getDeviceInventoryById,
  updateDeviceInventory,
  getDeviceInventorysByDeviceAndDateRange
} from '../dao/deviceInventoryDao';
import { getDevice } from '../dao';


export const getAllDeviceInventoryList = async payload => {
  let { page, limit, sortByName, search, status, connection_type, device_id } = payload;
  page = +page || OFFSET;
  limit = +limit || PAGE_LIMIT;

  let filter = {};
  if (status) {
    filter.status = payload.status;
  }
  if (connection_type) {
    filter.connection_type = String(connection_type).trim();
  }
  if (device_id) {
    filter.device_id = String(device_id).trim();
  }
  if (payload.sim_number) {
    filter.sim_number = String(payload.sim_number).trim();
  }
  // if (payload.from || payload.to) {
  //   filter.recorded_at = {};
  //   if (payload.from) filter.recorded_at[Sequelize.Op.gte] = new Date(payload.from);
  //   if (payload.to) filter.recorded_at[Sequelize.Op.lte] = new Date(payload.to);
  // }
  if (search) {
    const searchText = { [Sequelize.Op.iLike]: `%${search}%` };
    filter = {
      ...filter,
      [Sequelize.Op.or]: [
        { device_id: searchText },
        { device_type: searchText },
        { source: searchText }
      ]
    };
  }

let order = ['created_at', 'asc'];
  if (sortByName) {
    order = ['name', sortByName];
  }

  try {
    const list = await getDeviceInventoryList(filter, page, limit, order);
    return {
      message: MESSAGE_CONSTANTS.SUCCESS,
      data: {
        list: list.rows,
        totalPages: Math.ceil(list.count / limit),
        currentPage: page,
        totalCount: list.count
      }
    };
  } catch (err) {
    throw new CustomError(SERVER_ERROR, err.message);
  }
};

export const getDeviceInventoryDetail = async id => {
  const data = await getDeviceInventoryById({ id });
  if (!data) {
    throw new CustomError(NOT_FOUND, MESSAGE_CONSTANTS.RESOURCE_NOT_FOUND);
  }
  return {
    message: MESSAGE_CONSTANTS.SUCCESS,
    data
  };
};

export const createDeviceInventoryData = async payload => {
  try {
    if (!payload.holder_type) {
      payload.holder_type = HOLDER_TYPE.ADMIN;
    }
    const deviceInventory = await getDeviceInventory(
      {
        device_id: payload.device_id
      }
    );
    if (deviceInventory) {
      throw new CustomError(BAD_REQUEST, MESSAGE_CONSTANTS.DEVICE_ALREADY_EXISTS);
    }
    const data = await createDeviceInventory(payload);
    return {
      message: MESSAGE_CONSTANTS.SUCCESS,
      data
    };
  } catch (err) {
    throw new CustomError(
      err.status || SERVER_ERROR,
      err.message || MESSAGE_CONSTANTS.UNABLE_TO_SAVE_DATA,
      err.errors
    );
  }
};

export const updateDeviceInventoryDetail = async (id, payload) => {
  const current = await getDeviceInventory({ id });
  if (!current) {
    throw new CustomError(NOT_FOUND, MESSAGE_CONSTANTS.RESOURCE_NOT_FOUND);
  }

  const merged = normalizePayload({
    ...current.toJSON(),
    ...payload
  });
  const updated = await updateDeviceInventory(current, merged);

  return {
    message: MESSAGE_CONSTANTS.SUCCESS,
    data: updated
  };
};

export const deleteDeviceInventorys = async id => {
  const deletedCount = await deleteDeviceInventory({ id });
  if (!deletedCount) {
    throw new CustomError(NOT_FOUND, MESSAGE_CONSTANTS.RESOURCE_NOT_FOUND);
  }
  return {
    message: MESSAGE_CONSTANTS.SUCCESS
  };
};

const EARTH_RADIUS_KM = 6371;
const DEFAULT_STOP_THRESHOLD_MINUTES = 15;

const toRadians = deg => (deg * Math.PI) / 180;

const haversineDistance = (lat1, lon1, lat2, lon2) => {
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLon / 2) ** 2;
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

const formatDuration = ms => {
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const parts = [];
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  if (seconds || !parts.length) parts.push(`${seconds}s`);
  return parts.join(' ');
};

const buildTrip = (points, index) => {
  const first = points[0];
  const last = points[points.length - 1];

  let totalDistanceKm = 0;
  for (let i = 1; i < points.length; i++) {
    totalDistanceKm += haversineDistance(
      Number(points[i - 1].latitude),
      Number(points[i - 1].longitude),
      Number(points[i].latitude),
      Number(points[i].longitude)
    );
  }

  const startTime = new Date(first.recorded_at);
  const endTime = new Date(last.recorded_at);
  const durationMs = endTime - startTime;
  const durationHours = durationMs / 3600000;

  return {
    trip_number: index + 1,
    start_time: startTime,
    end_time: endTime,
    duration_ms: durationMs,
    duration: formatDuration(durationMs),
    start_location: { latitude: Number(first.latitude), longitude: Number(first.longitude) },
    end_location: { latitude: Number(last.latitude), longitude: Number(last.longitude) },
    distance_km: Math.round(totalDistanceKm * 100) / 100,
    avg_speed_kmh: durationHours > 0
      ? Math.round((totalDistanceKm / durationHours) * 100) / 100
      : 0,
    point_count: points.length,
    locations: points
  };
};

