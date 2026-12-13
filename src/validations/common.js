/**
 * @file This file define the validation used in auth routes.
 */
import Joi from 'joi';
import { CONTENT_TYPES, MESSAGE_CONSTANTS, VEHICLE_TYPES } from '../constants';

export const common = {
  getListing: {
    query: Joi.object({
      type: Joi.string().required()
    })
  },
  foregroundBackground: {
    body: Joi.object({
      device_type: Joi.string().valid('WEB', 'ANDROID', 'IOS').required(),
      device_id: Joi.string().allow('', null),
      push_token: Joi.string().allow('', null),
      metadata: Joi.object().allow('', null)
    })
  },
  imageGeneration: {
    query: Joi.object({
      keyword: Joi.string().allow('', null)
    })
  },
  contentGeneration: {
    query: Joi.object({
      keyword: Joi.string().allow('', null)
    })
  },
  content: {
    query: Joi.object({
      type: Joi.string().valid(Object.values(CONTENT_TYPES)).required()
    })
  },
  getVehiclesMakes: {
    params: Joi.object({
      type: Joi.string().valid(...Object.values(VEHICLE_TYPES)).required()
    })
  },
  getVehiclesModels: {
    params: Joi.object({
      type: Joi.string().valid(...Object.values(VEHICLE_TYPES)).required(),
      makeId: Joi.string().required()
    })
  }
};
