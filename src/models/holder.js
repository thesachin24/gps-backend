import Sequelize from "sequelize";

import sequelize from "./index";

const Holder = sequelize.define(
  "holders",
  {
    id: {
      allowNull: false,
      autoIncrement: true,
      primaryKey: true,
      type: Sequelize.BIGINT,
    },

    name: {
      allowNull: true,
      type: Sequelize.STRING,
    },

    phone: {
      allowNull: false,
      type: Sequelize.STRING,
    },

    address: {
      allowNull: true,
      type: Sequelize.STRING,
    },

    city: {
      allowNull: false,
      type: Sequelize.STRING,
    },

    state: {
      allowNull: true,
      type: Sequelize.STRING,
    },

    pincode: {
      allowNull: true,
      type: Sequelize.STRING,
    },

    country: {
      allowNull: true,
      type: Sequelize.STRING,
      defaultValue: "India",
    },

    status: {
      allowNull: false,
      type: Sequelize.ENUM(
        "ACTIVE",
        "INACTIVE"
      ),
      defaultValue: "ACTIVE",
    },

    locality: {
      allowNull: true,
      type: Sequelize.STRING,
    },

    latitude: {
      allowNull: true,
      type: Sequelize.FLOAT,
    },

    longitude: {
      allowNull: true,
      type: Sequelize.FLOAT,
    },

    holder_type: {
      allowNull: false,
      type: Sequelize.ENUM(
        "ADMIN",
        "DISTRIBUTOR",
        "DEALER",
        "CUSTOMER"
      ),
    },

    created_at: {
      allowNull: false,
      defaultValue: Sequelize.literal("CURRENT_TIMESTAMP"),
      type: Sequelize.DATE,
    },

    updated_at: {
      allowNull: false,
      defaultValue: Sequelize.literal("CURRENT_TIMESTAMP"),
      type: Sequelize.DATE,
    },
  },
  {
    tableName: "holders",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",

    indexes: [
      {
        unique: true,
        fields: ["holder_type", "holder_id"],
      },
    ],
  }
);

export default Holder;