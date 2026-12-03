// models/WebAuthnCredential.js
export default (sequelize, DataTypes) => {
  const WebAuthnCredential = sequelize.define('WebAuthnCredential', {
    id:            { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    userId:        { type: DataTypes.INTEGER, allowNull: false, field: 'user_id' },
    credentialId:  { type: DataTypes.TEXT,    allowNull: false, unique: true, field: 'credential_id' },
    publicKey:     { type: DataTypes.TEXT,    allowNull: false, field: 'public_key' },
    counter:       { type: DataTypes.BIGINT,  allowNull: false, defaultValue: 0 },
    transports:    { type: DataTypes.JSONB,   defaultValue: [] },
    deviceType:    { type: DataTypes.TEXT,    field: 'device_type' },
    backedUp:      { type: DataTypes.BOOLEAN, defaultValue: false, field: 'backed_up' },
    createdAt:     { type: DataTypes.DATE,    field: 'created_at' },
    lastUsedAt:    { type: DataTypes.DATE,    field: 'last_used_at' },
  }, {
    tableName: 'webauthn_credentials',
    timestamps: false,
  });
  return WebAuthnCredential;
};