import express from 'express';
const adminRoutes = express.Router({ mergeParams: true });
import validate from 'express-joi-validator';

import { catchValidationErrors, authenticateAdmin } from '../middleware/index';
import { admin } from '../validations/index';
import { createAdAdmin, createHolderAdmin, createCategoryAdmin, createDeviceInventoryAdmin, createOptionAdmin, createSubCategoryAdmin, deleteAdAdmin, deleteHolderAdmin, deleteBusinessAdmin, deleteCategoryAdmin, deleteSubCategoryAdmin, deleteUserAdmin, getAdsListAdmin, getAvaailedBusinessListAdmin, getBusinessListAdmin, getCategoryListAdmin, getDashboardAdmin, getDeviceInventoryListAdmin, getHoldersListAdmin, getMatrimonialListAdmin, getOptionsListAdmin, getSubCategoryListAdmin, getUsersListAdmin, updateAdAdmin, updateHolderAdmin, updateBusinessAdmin, updateCategoryAdmin, updateMatrimonialAdmin, updateMediaAdmin, updateOptionAdmin, updateSubCategoryAdmin, updateUserAdmin } from '../controller';



/**
 * @swagger
 * /admin/dashboard:
 *   get:
 *     description: Get Admin dashboard
 *     security:
 *     - Bearer: []
 *     tags:
 *     - Admin Users
 *     responses:
 *       200:
 *         description: Leads list
 */
adminRoutes.get(
  '/dashboard',
  authenticateAdmin,
  catchValidationErrors,
  getDashboardAdmin
);


/**
 * @swagger
 * /admin/users:
 *   get:
 *     description: Get Users List
 *     security:
 *     - Bearer: []
 *     tags:
 *     - Admin Users
 *     parameters:
 *       - name: search
 *         description: text to search.
 *         in: query
 *         type: string
 *       - name: page
 *         description: page index number.
 *         in: query
 *         type: number
 *       - name: limit
 *         description: page offset.
 *         in: query
 *         type: number
 *       - name: search
 *         description: Keyword search.
 *         in: query
 *         type: string
 *       - name: status
 *         description: Status (NEW | REJECTED | APPROVED | MAX_QUOTES).
 *         in: query
 *         type: string
 *     responses:
 *       200:
 *         description: Leads list
 */
adminRoutes.get(
  '/users',
  authenticateAdmin,
  validate(admin.getUsersList),
  catchValidationErrors,
  getUsersListAdmin
);

/**
 * @swagger
 * /admin/device-inventory:
 *   get:
 *     description: Get Device Inventory List
 *     security:
 *     - Bearer: []
 *     tags:
 *     - Admin Device Inventory
 *     parameters:
 *       - name: search
 *         description: text to search.
 *         in: query
 *         type: string
 *       - name: page
 *         description: page index number.
 *         in: query
 *         type: number
 *       - name: limit
 *         description: page offset.
 *         in: query
 *         type: number
 *       - name: search
 *         description: Keyword search.
 *         in: query
 *         type: string
 *       - name: status
 *         description: Status (NEW | REJECTED | APPROVED | MAX_QUOTES).
 *         in: query
 *         type: string
 *     responses:
 *       200:
 *         description: Leads list
 */
adminRoutes.get(
  '/device-inventory',
  authenticateAdmin,
  validate(admin.getDeviceInventory),
  catchValidationErrors,
  getDeviceInventoryListAdmin
);

/**
 * @swagger
 * /admin/device-inventory:
 *   post:
 *     description: Create Device Inventory
 *     security:
 *     - Bearer: []
 *     tags:
 *     - Admin Device Inventory
 */
adminRoutes.post(
  '/device-inventory',
  authenticateAdmin,
  validate(admin.createDeviceInventory),
  catchValidationErrors,
  createDeviceInventoryAdmin
);

/**
 * @swagger
 * /admin/users/{id}:
 *   put:
 *     description: Update User
 *     security:
 *     - Bearer: []
 *     tags:
 *     -  Admin Users
 *     parameters:
 *       - name: rating
 *         description: Rating.
 *         in: formData
 *         required: true
 *         type: number
 *       - name: User
 *         description: Enter User.
 *         in: formData
 *         type: string
 *     responses:
 *       200:
 *         description: User Details
 */
adminRoutes.put(
  '/users/:id',
  authenticateAdmin,
  validate(admin.updateUser),
  catchValidationErrors,
  updateUserAdmin
);




/**
 * @swagger
 * /admin/holders:
 *   get:
 *     description: Get Holders List
 *     security:
 *     - Bearer: []
 *     tags:
 *     - Admin Holders
 *     parameters:
 *       - name: search
 *         description: text to search.
 *         in: query
 *         type: string
 *       - name: page
 *         description: page index number.
 *         in: query
 *         type: number
 *       - name: limit
 *         description: page offset.
 *         in: query
 *         type: number
 *       - name: search
 *         description: Keyword search.
 *         in: query
 *         type: string
 *     responses:
 *       200:
 *         description: Leads list
 */
adminRoutes.get(
  '/holders',
  authenticateAdmin,
  validate(admin.getHoldersList),
  catchValidationErrors,
  getHoldersListAdmin
);

//Create Holders

/**
 * @swagger
 * /admin/holders:
 *   post:
 *     description: Create Holder
 *     security:
 *     - Bearer: []
 *     tags:
 *     -  Holder
 *     parameters:
 *       - name: rating
 *         description: Rating.
 *         in: formData
 *         required: true
 *         type: number
 *       - name: holder
 *         description: Enter Holder.
 *         in: formData
 *         type: string
 *     responses:
 *       201:
 *         description: Holder Details
 */
adminRoutes.post(
  '/holders',
  authenticateAdmin,
  validate(admin.createHolder),
  catchValidationErrors,
  createHolderAdmin
);


/**
 * @swagger
 * /admin/holders/{id}:
 *   put:
 *     description: Update Holder
 *     security:
 *     - Bearer: []
 *     tags:
 *     -  Admin Holders
 *     parameters:
 *       - name: rating
 *         description: Rating.
 *         in: formData
 *         required: true
 *         type: number
 *       - name: Holder
 *         description: Enter Holder.
 *         in: formData
 *         type: string
 *     responses:
 *       200:
 *         description: Holder Details
 */
adminRoutes.put(
  '/holders/:id',
  authenticateAdmin,
  validate(admin.updateHolder),
  catchValidationErrors,
  updateHolderAdmin
);

/**
 * @swagger
 * /admin/options:
 *   post:
 *     description: Create Ad
 *     security:
 *     - Bearer: []
 *     tags:
 *     - Admin Ads
 *     responses:
 *       200:
 *         description: Create Ads
 */
adminRoutes.post(
  '/options',
  authenticateAdmin,
  catchValidationErrors,
  createOptionAdmin
);


/**
 * @swagger
 * /admin/options:
 *   get:
 *     description: Get Option List
 *     security:
 *     - Bearer: []
 *     tags:
 *     - Admin Ads
 *     parameters:
 *       - name: search
 *         description: text to search.
 *         in: query
 *         type: string
 *       - name: page
 *         description: page index number.
 *         in: query
 *         type: number
 *       - name: limit
 *         description: page offset.
 *         in: query
 *         type: number
 *       - name: search
 *         description: Keyword search.
 *         in: query
 *         type: string
 *       - name: status
 *         description: Status (NEW | REJECTED | APPROVED | MAX_QUOTES).
 *         in: query
 *         type: string
 *     responses:
 *       200:
 *         description: Leads list
 */
adminRoutes.get(
  '/options',
  authenticateAdmin,
  catchValidationErrors,
  getOptionsListAdmin
);



/**
 * @swagger
 * /admin/options/{id}:
 *   put:
 *     description: Update Options
 *     security:
 *     - Bearer: []
 *     tags:
 *     -  Admin Ads
 *     parameters:
 *       - name: rating
 *         description: Rating.
 *         in: formData
 *         required: true
 *         type: number
 *       - name: Option
 *         description: Enter Option.
 *         in: formData
 *         type: string
 *     responses:
 *       200:
 *         description: Option Details
 */
adminRoutes.put(
  '/options',
  authenticateAdmin,
  // validate(admin.updateOption),
  catchValidationErrors,
  updateOptionAdmin
);


// /**
//  * @swagger
//  * /admin/users/{id}:
//  *   delete:
//  *     description: Delete User
//  *     security:
//  *     - Bearer: []
//  *     tags:
//  *     -  Admin User
//  *     parameters:
//  *       - name: rating
//  *         description: Rating.
//  *         in: formData
//  *         required: true
//  *         type: number
//  *       - name: Holder
//  *         description: Enter User.
//  *         in: formData
//  *         type: string
//  *     responses:
//  *       200:
//  *         description: User Details
//  */ 
// adminRoutes.delete(
//   '/users/:id',
//   authenticateAdmin,
//   validate(admin.idOnly),
//   catchValidationErrors,
//   deleteUserAdmin
// );

export default adminRoutes;