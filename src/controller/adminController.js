import {
  OK,
  CREATED,
  SERVER_ERROR,
  OFFSET,
  PAGE_LIMIT,
  MESSAGE_CONSTANTS
} from '../constants';
import logger from '../config/logger';
import {
  updateLeadDetailAdmin,
  getAllLeadsAdmin,
  getAllOrdersAdmin,
  getOrderDetailAdmin,
  updateConsultationDetailAdmin,
  getAllUsers,
  updateUserDetails,
  getDashboardDataAdmin,
  getAllOptions,
  updateOptions,
  deleteUsers,
  getAllDeviceInventoryList,
  createDeviceInventory,
  createDeviceInventoryData,
  getAllHolders,
  updateHolderDetail,
  createHolders,
} from '../service';
import { createHolder } from '../dao/holderDao';

export const getDashboardAdmin = async (req, res) => {
  const {
    auth: { user_id },
    query: { start_date, end_date }
  } = req;
  try {
    const dashboard = await getDashboardDataAdmin({ start_date, end_date, user_id });
    return res.status(OK).json(dashboard);
  } catch (err) {
    logger.error(err);
    return res.status(err.status || SERVER_ERROR).json({ ...err, message: err.message });
  }
};


export const createDeviceInventoryAdmin = async (req, res) => {
  try {
    const {
      body
    } = req;
    const created = await createDeviceInventoryData(body);
    return res.status(CREATED).json(created);
  } catch (err) {
    logger.error(err);
    return res.status(err.status || SERVER_ERROR).json({ ...err, message: err.message });
  }
};


export const getDeviceInventoryListAdmin = async (req, res) => {
  let {
    query: { search, page, limit, sortByName, status, connection_type, device_id, sim_number }
  } = req;
  page = +page || OFFSET;
  limit = +limit || PAGE_LIMIT;
  try {
    const list = await getAllDeviceInventoryList({search, page, limit, sortByName, status, connection_type, device_id, sim_number});
    return res.status(OK).json(list);
  } catch (err) {
    logger.error(err);
    return res.status(err.status || SERVER_ERROR).json({ ...err, message: err.message });
  }
}

export const getUsersListAdmin = async (req, res) => {
  let {
    query: { search, page, limit, sortByName, status }
  } = req;
  page = +page || OFFSET;
  limit = +limit || PAGE_LIMIT;
  try {
    const list = await getAllUsers({search, page, limit, sortByName, status});
    return res.status(OK).json(list);
  } catch (err) {
    logger.error(err);
    return res.status(err.status || SERVER_ERROR).json({ ...err, message: err.message });
  }
}


export const updateUserAdmin = async (req, res) => {
  const {
    body,
    params: { id }
  } = req;
  try {
    const admin = await updateUserDetails(id, body);
    return res.status(OK).json(admin);
  } catch (err) {
    logger.error(err);
    return res.status(err.status || SERVER_ERROR).json({ ...err, message: err.message });
  }
};


export const getHoldersListAdmin = async (req, res) => {
  let {
    query: { search, page, limit, sortByName, status }
  } = req;
  page = +page || OFFSET;
  limit = +limit || PAGE_LIMIT;
  try {
    const list = await getAllHolders({search, page, limit, sortByName, status});
    return res.status(OK).json(list);
  } catch (err) {
    logger.error(err);
    return res.status(err.status || SERVER_ERROR).json({ ...err, message: err.message });
  }
}

export const createHolderAdmin = async (req, res) => {
  const {
    body
  } = req;
  try {
    const holder = await createHolders(body);
    return res.status(CREATED).json(holder);
  }
  catch (err) {
    logger.error(err);
    return res.status(err.status || SERVER_ERROR).json({ ...err, message: err.message });
  }
}

export const updateHolderAdmin = async (req, res) => {
  const {
    body,
    params: { id }
  } = req;
  try {
    const holder = await updateHolderDetail(id, body);
    return res.status(OK).json(holder);
  } catch (err) {
    logger.error(err);
    return res.status(err.status || SERVER_ERROR).json({ ...err, message: err.message });
  }
};



export const createOptionAdmin = async (req, res) => {
  try {
    const {
      auth: { user_id },
      params: { banner_id },
      body } = req
    // const banner = await createAds(body, banner_id, user_id);
    // return res.status(CREATED).json(banner);
  } catch (err) {
    logger.error(err);
    return res.status(err.status || SERVER_ERROR).json({ ...err, message: err.message });
  }
};


export const getOptionsListAdmin = async (req, res) => {
  let {
    query: {}
  } = req;
  try {
    const list = await getAllOptions();
    return res.status(OK).json(list);
  } catch (err) {
    logger.error(err);
    return res.status(err.status || SERVER_ERROR).json({ ...err, message: err.message });
  }
}

export const updateOptionAdmin = async (req, res) => {
  const {
    body
  } = req;
  try {
    const admin = await updateOptions(body);
    return res.status(OK).json(admin);
  } catch (err) {
    logger.error(err);
    return res.status(err.status || SERVER_ERROR).json({ ...err, message: err.message });
  }
}
export const deleteUserAdmin = async (req, res) => {
  const {
    params: { id }
  } = req;
  try {
    const user = await deleteUsers(id);
    return res.status(OK).json(user);
  } catch (err) {
    logger.error(err);
    return res.status(err.status || SERVER_ERROR).json({ ...err, message: err.message });
  }
};
