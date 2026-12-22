/**
 * @file This file define the app routes for all end-points.
 */
import express from 'express';
const router = express.Router({ mergeParams: true });
const swagger = require('swagger-ui-express');
import swaggerConfig from '../config/swagger';
import authRoutes from './authRoutes';
// import deviceLocationRoutes from './deviceLocationRoutes';
import deviceRoutes from './deviceRoutes';
import assetRoutes from './assetRoutes';
import commonRoutes from './commonRoutes';
import profileRoutes from './profileRoutes';
import geofenceRoutes from './geofenceRoutes';
import eventRoutes from './eventRoutes';
import paymentRoutes from './paymentRoutes';
import webhookRoutes from './webhookRoutes';
import adminRoutes from './adminRoutes';

router.use('/api-docs', swagger.serve, swagger.setup(swaggerConfig));

router.use('/auth', authRoutes);

// router.use('/device-locations', deviceLocationRoutes);

router.use('/devices', deviceRoutes);

router.use('/assets', assetRoutes);

router.use('/common', commonRoutes);

router.use('/profile', profileRoutes);

router.use('/geofences', geofenceRoutes);

router.use('/events', eventRoutes);

router.use('/payments', paymentRoutes);

router.use('/webhooks', webhookRoutes);

router.use('/admin', adminRoutes);

export default router;
