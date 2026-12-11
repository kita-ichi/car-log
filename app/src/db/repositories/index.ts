/**
 * リポジトリ層のエントリポイント。
 * frontend-developer はここから import して使う。
 */
export {
  vehicleRepository,
  createVehicleRepository,
  type VehicleInput,
  type VehicleUpdate,
  type VehicleRepository,
  type VehiclePhotoInput,
  type PhotoAssignment,
  type PhotoAdjustAssignment,
} from './vehicleRepository'
export {
  fuelRecordRepository,
  createFuelRecordRepository,
  type FuelRecordInput,
  type FuelRecordUpdate,
  type FuelRecordRepository,
} from './fuelRecordRepository'
export {
  maintenanceRepository,
  createMaintenanceRepository,
  type MaintenanceRecordInput,
  type MaintenanceRecordUpdate,
  type MaintenanceRepository,
  // 同時実施(グループ記録・F-23)
  type MaintenanceGroupInput,
  type MaintenanceTargetInput,
  type MaintenanceWorkRef,
  type MaintenanceWorkUpdate,
} from './maintenanceRepository'
export {
  maintenanceItemRepository,
  createMaintenanceItemRepository,
  type MaintenanceItemInput,
  type MaintenanceItemUpdate,
  type MaintenanceItemRepository,
} from './maintenanceItemRepository'
export {
  reminderRepository,
  createReminderRepository,
  type ReminderRuleInput,
  type ReminderRuleUpdate,
  type ReminderRepository,
  type VehicleReminderStatus,
} from './reminderRepository'
export {
  settingsRepository,
  createSettingsRepository,
  type SettingsRepository,
} from './settingsRepository'
