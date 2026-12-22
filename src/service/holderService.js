import Sequelize from 'sequelize';
import {
  MESSAGE_CONSTANTS,
  NOT_FOUND,
  SERVER_ERROR,
  FORBIDDEN,
  CONFLICT
} from '../constants';
import {
  getHolderList,
  getHolder,
  getHolderById,
  createHolder,
  updateHolder,
  deleteHolder
} from '../dao/holderDao';
import { CustomError } from '../utils';
import { createDeviceHolderMap, deleteDeviceHolderMap, getDevice, getDeviceHolderMap } from '../dao';

const pickUpdatableFields = payload => {
  const allowed = [
    'type',
    'name',
    'registration_number',
    'make',
    'model',
    'color',
    'metadata'
  ];
  const out = {};
  allowed.forEach(key => {
    if (payload[key] !== undefined) {
      out[key] = payload[key];
    }
  });
  return out;
};

export const getAllHolders = async payload => {
  const { search, offset, limit, sortByName } = payload;
  let { filter } = payload;
  let order = ['id', 'desc'];

  if (search) {
    const searchText = { [Sequelize.Op.iLike]: `%${search}%` };
    filter = {
      ...filter,
      [Sequelize.Op.or]: [
        { name: searchText },
        { registration_number: searchText },
        { make: searchText },
        { model: searchText }
      ]
    };
  }

  if (sortByName) {
    order = ['name', sortByName];
  }

  try {
    const list = await getHolderList(filter, offset, limit, order);
    return {
      message: MESSAGE_CONSTANTS.SUCCESS,
      data: {
        list: list.rows,
        totalPages: Math.ceil(list.count / limit),
        currentPage: offset,
        totalCount: list.count
      }
    };
  } catch (err) {
    throw new CustomError(SERVER_ERROR, err.message);
  }
};

export const getHolderDetail = async (id, user_id) => {
  const data = await getHolderById({ id, user_id });
  if (!data) {
    throw new CustomError(NOT_FOUND, MESSAGE_CONSTANTS.HOLDER_NOT_FOUND);
  }
  return {
    message: MESSAGE_CONSTANTS.SUCCESS,
    data
  };
};

export const createHolders = async (payload) => {
  try {
    const holder = await getHolder({ phone: payload.phone, holder_type: payload.holder_type });
    if (holder) {
      throw new CustomError(CONFLICT, MESSAGE_CONSTANTS.HOLDER_ALREADY_EXISTS);
    }
    const created = await createHolder(payload);
    return {
      message: MESSAGE_CONSTANTS.HOLDER_CREATE_SUCCESS,
      data: created
    };
  } catch (err) {
    throw new CustomError(
      SERVER_ERROR,
      MESSAGE_CONSTANTS.UNABLE_TO_SAVE_DATA,
      err.message
    );
  }
};

export const updateHolderDetail = async (id, payload) => {
  const holder = await getHolder({ id });
  if (!holder) {
    throw new CustomError(NOT_FOUND, MESSAGE_CONSTANTS.HOLDER_NOT_FOUND);
  }

  try {
    const updated = await updateHolder(holder, payload);
    return {
      message: MESSAGE_CONSTANTS.HOLDER_UPDATE_SUCCESS,
      data: updated
    };
  } catch (err) {
    throw new CustomError(
      SERVER_ERROR,
      MESSAGE_CONSTANTS.UNABLE_TO_UPDATE_DATA,
      err.message
    );
  }
};

export const deleteHolders = async (id, user_id) => {
  const holder = await getHolder({ id });
  if (!holder) {
    throw new CustomError(NOT_FOUND, MESSAGE_CONSTANTS.HOLDER_NOT_FOUND);
  }
  if (user_id && holder.user_id !== user_id) {
    throw new CustomError(FORBIDDEN, MESSAGE_CONSTANTS.ACCESS_DENIED);
  }

  try {
    await deleteHolder({ id });
    return {
      message: MESSAGE_CONSTANTS.HOLDER_DELETE_SUCCESS
    };
  } catch (err) {
    throw new CustomError(
      SERVER_ERROR,
      MESSAGE_CONSTANTS.UNABLE_TO_DELETE_DATA,
      err.message
    );
  }
};
