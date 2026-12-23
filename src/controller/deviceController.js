import logger from '../config/logger';
import {
  OK,
  CREATED,
  SERVER_ERROR,
  OFFSET,
  PAGE_LIMIT
} from '../constants';
import {
  getAllDevices,
  getDeviceDetail,
  createDevices,
  updateDeviceDetail,
  deleteDevices,
  getDeviceTripsData,
  getAllDeviceLocationListData,
  getDeviceSummaryData,
  getDeviceDailyAnalytics
} from '../service';

export const getDeviceList = async (req, res) => {
  let {
    query: { search, page, limit, sortByName },
    auth: { user_id }
  } = req;
  page = +page || OFFSET;
  limit = +limit || PAGE_LIMIT;
  try {
    const filter = { owner_id: user_id, owner_type: 'USER' };
    const deviceList = await getAllDevices({
      search,
      offset: page,
      limit,
      sortByName,
      filter
    });
    return res.status(OK).json(deviceList);
  } catch (err) {
    logger.error(err);
    return res.status(err.status || SERVER_ERROR).json({ ...err, message: err.message });
  }
};

export const getDeviceDetails = async (req, res) => {
  const {
    auth: { user_id },
    params: { id }
  } = req;
  try {
    const detail = await getDeviceDetail(id, user_id);
    return res.status(OK).json(detail);
  } catch (err) {
    logger.error(err);
    return res.status(err.status || SERVER_ERROR).json({ ...err, message: err.message });
  }
};

export const createDevice = async (req, res) => {
  try {
    const {
      auth: { user_id },
      body
    } = req;
    const created = await createDevices(body, user_id, 'USER');
    return res.status(CREATED).json(created);
  } catch (err) {
    console.log(err);
    logger.error(err);
    return res.status(err.status || SERVER_ERROR).json({ ...err, message: err.message });
  }
};

export const updateDevice = async (req, res) => {
  const {
    body,
    auth: { user_id },
    params: { id }
  } = req;
  try {
    const updated = await updateDeviceDetail(id, body, user_id);
    return res.status(OK).json(updated);
  } catch (err) {
    logger.error(err);
    return res.status(err.status || SERVER_ERROR).json({ ...err, message: err.message });
  }
};

export const deleteDevice = async (req, res) => {
  const {
    auth: { user_id },
    params: { id }
  } = req;
  try {
    const result = await deleteDevices(id, user_id);
    return res.status(OK).json(result);
  } catch (err) {
    logger.error(err);
    return res.status(err.status || SERVER_ERROR).json({ ...err, message: err.message });
  }
};

export const getAllDeviceLocationList = async (req, res) => {
  const { params: { id }, query } = req;
  try {
    const response = await getAllDeviceLocationListData({ id, ...query });
    return res.status(OK).json(response);
  } catch (err) {
    logger.error(err);
    return res.status(err.status || SERVER_ERROR).json({ ...err, message: err.message });
  }
};

export const getDeviceTrips = async (req, res) => {
  const { params: { id }, query } = req;
  try {
    const response = await getDeviceTripsData({ id, ...query });
    return res.status(OK).json(response);
  } catch (err) {
    logger.error(err);
    return res.status(err.status || SERVER_ERROR).json({ ...err, message: err.message });
  }
};

//Summary
export const getDeviceSummary = async (req, res) => {
  const { params: { id }, 
  query: { from, to },
  auth: { user_id }
 } = req;
  try {
    const response = await getDeviceSummaryData({ id, from, to, owner_id: user_id });
    return res.status(OK).json(response);
  } catch (err) {
    logger.error(err);
    return res.status(err.status || SERVER_ERROR).json({ ...err, message: err.message });
  }
};

export const getDeviceDailyAnalyticsData = async (req, res) => {
  const { params: { id }, query: { days, stop_duration } } = req;
  try {
    const response = await getDeviceDailyAnalytics({ id, days, stop_duration });
    return res.status(OK).json(response);
  } catch (err) {
    logger.error(err);
    return res.status(err.status || SERVER_ERROR).json({ ...err, message: err.message });
  }
};