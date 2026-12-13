/**
 * @file Validation schemas for hardware device routes.
 */
import Joi from 'joi';
import { NOTIFICATIONS } from '../constants';

export const device = {
  getDeviceList: {
    query: {
      search: Joi.string().optional().allow('', null),
      page: Joi.number().optional(),
      limit: Joi.number().optional(),
      sortByName: Joi.string().valid('asc', 'desc', 'ASC', 'DESC').optional()
    }
  },
  createDevice: {
    body: {
      device_id: Joi.string().trim().optional().allow('', null),
      // device_name: Joi.string().trim().optional().allow('', null),
      // device_type: Joi.string().trim().optional(),
      // firmware_version: Joi.string().trim().optional().allow('', null),
      // connection_type: Joi.string().trim().optional(),
      // sim_number: Joi.string().trim().optional().allow('', null),
      // owner_id: Joi.number().integer().positive().optional().allow(null),
      // owner_type: Joi.string().valid('USER', 'DISTRIBUTOR', 'ADMIN').optional().allow(null),
      // is_active: Joi.boolean().optional()
      qr_uuid: Joi.string().uuid().trim().optional().allow('', null)
    }
  },
  updateDevice: {
    params: {
      id: Joi.number().integer().positive().required()
    },
    body: {
      device_id: Joi.string().trim().optional(),
      device_name: Joi.string().trim().optional(),
      device_type: Joi.string().trim().optional(),
      firmware_version: Joi.string().trim().optional().allow('', null),
      connection_type: Joi.string().trim().optional(),
      sim_number: Joi.string().trim().optional().allow('', null),
      owner_id: Joi.number().integer().positive().optional().allow(null),
      owner_type: Joi.string().valid('USER', 'DISTRIBUTOR', 'ADMIN').optional().allow(null),
      notifications: Joi.object()
      .keys({
        IGNITION_ON: Joi.boolean(),
        IGNITION_OFF: Joi.boolean(),
        OVERSPEED: Joi.boolean(),
        GEOFENCE_ENTER: Joi.boolean(),
        GEOFENCE_EXIT: Joi.boolean(),
      })
      .optional()
      .allow(null),
      is_active: Joi.boolean().optional()
    }
  },
  idOnly: {
    params: {
      id: Joi.number().integer().positive().required()
    }
  },
  getDeviceLocations: {
    query: {
      user_id: Joi.number().integer().optional().allow('', null),
      device_id: Joi.string().optional().allow('', null),
      device_type: Joi.string().optional().allow('', null),
      source: Joi.string().optional().allow('', null),
      search: Joi.string().optional().allow('', null),
      from: Joi.date().iso().optional(),
      to: Joi.date().iso().optional(),
      page: Joi.number().optional(),
      limit: Joi.number().optional(),
      sortByRecordedAt: Joi.string().valid('asc', 'desc', 'ASC', 'DESC').optional()
    }
  },
  getDeviceTrips: {
    params: {
      id: Joi.number().integer().positive().required()
    },
    query: {
      from: Joi.string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
  
      to: Joi.string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
      stop_duration: Joi.number().integer().min(1).max(1440).optional().default(15)
    }
  },
  getDeviceSummary: {
    params: {
      id: Joi.number().integer().positive().required()
    },
    query: {
      from: Joi.string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
  
      to: Joi.string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
    }
  },
  getDeviceDailyAnalytics: {
    params: {
      id: Joi.number().integer().positive().required()
    },
    query: {
      days: Joi.number().integer().min(1).max(365).optional().default(30),
      stop_duration: Joi.number().integer().min(1).max(1440).optional().default(15)
    }
  }
};
