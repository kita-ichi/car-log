/**
 * 入力バリデーション — 純粋関数のみ。UI・DBに依存しない。
 * 参照: docs/design/画面設計書.md §0.2 バリデーション表示の共通ルール / 要件定義書 §6.1
 *
 * レベルの意味:
 *   - error   : 必須未入力・不正値。保存ボタンを無効化する(保存不可)
 *   - warning : ODO逆行 / タンク容量超過 / 燃費1〜60km/L範囲外。
 *               欄下に警告チップを表示するが「保存はブロックしない」
 */
import { previewFuelEconomy, type FuelRecordForCalc } from './fuelEconomy'
import { duplicatedTargetKeys } from './maintenanceGroup'

export type ValidationLevel = 'error' | 'warning'

export type ValidationCode =
  // エラー(保存不可)
  | 'odo_required'
  | 'fuel_amount_required'
  | 'date_required'
  | 'maintenance_type_required'
  /** 同じ項目を2つ選んだ(F-23 同時実施。1レコード = 1項目を保てない) */
  | 'maintenance_type_duplicated'
  | 'name_required'
  | 'invalid_number'
  | 'name_too_long'
  | 'name_duplicated'
  | 'interval_required'
  | 'not_integer'
  // 警告(保存可)
  | 'odo_reversal'
  | 'tank_capacity_exceeded'
  | 'economy_out_of_range'
  | 'future_date'
  | 'interval_out_of_range'

export interface ValidationIssue {
  level: ValidationLevel
  code: ValidationCode
  /** 対象フィールド名(警告チップを出す欄の特定に使う) */
  field: string
  /** 表示用メッセージ(日本語) */
  message: string
}

export interface ValidationResult {
  issues: ValidationIssue[]
  errors: ValidationIssue[]
  warnings: ValidationIssue[]
  /** エラーが無ければ true(警告があっても保存可) */
  canSave: boolean
}

/** 燃費の妥当範囲(km/L)。範囲外は入力ミスの可能性として警告(要件 §6.1) */
export const ECONOMY_RANGE = { min: 1, max: 60 } as const

/** 端末ローカルの今日 'YYYY-MM-DD'(テストでは context.today で差し替える) */
const localToday = (): string => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate(),
  ).padStart(2, '0')}`
}

/** 日付が未来なら警告を返す(B-4: 保存はブロックしない) */
const futureDateIssue = (
  date: string | null | undefined,
  today: string | null | undefined,
): ValidationIssue | null => {
  if (!date || date <= (today || localToday())) return null
  return {
    level: 'warning',
    code: 'future_date',
    field: 'date',
    message: '未来の日付です。入力ミスの可能性があります',
  }
}

const buildResult = (issues: ValidationIssue[]): ValidationResult => {
  const errors = issues.filter((i) => i.level === 'error')
  const warnings = issues.filter((i) => i.level === 'warning')
  return { issues, errors, warnings, canSave: errors.length === 0 }
}

/** 入力途中の値: 未入力は null/undefined で表現する */
export interface FuelRecordFormInput {
  date?: string | null
  odo?: number | null
  fuelAmount?: number | null
  /** 任意項目。未入力は null/undefined(エラーにはならない) */
  totalPrice?: number | null
  isFullTank: boolean
}

/** バリデーションに使う周辺情報 */
export interface FuelValidationContext {
  /** 対象車両の直前(最新)記録のODO。無ければ null(ODO逆行警告に使用) */
  previousOdo?: number | null
  /** 対象車両のタンク容量(L)。未設定なら null(容量超過警告に使用) */
  tankCapacity?: number | null
  /** 対象車両の既存の全給油記録(燃費範囲警告のプレビュー計算に使用) */
  existingRecords?: readonly FuelRecordForCalc[]
  /** 「今日」の 'YYYY-MM-DD'(未来日付警告の基準)。省略時は端末ローカルの今日 */
  today?: string | null
}

const isEmpty = (v: number | null | undefined): v is null | undefined =>
  v === null || v === undefined || Number.isNaN(v)

/**
 * 給油記録入力のバリデーション(S-02 / S-04)。
 * 入力のたびに呼び出してライブ再評価する想定。
 *
 * 必須はODO・給油量の2項目のみ(金額は任意 — 要件 F-02)。
 */
export function validateFuelRecord(
  input: FuelRecordFormInput,
  context: FuelValidationContext = {},
): ValidationResult {
  const issues: ValidationIssue[] = []

  // --- エラー(必須・不正値。保存不可) ---
  if (!input.date) {
    issues.push({
      level: 'error',
      code: 'date_required',
      field: 'date',
      message: '給油日を入力してください',
    })
  }
  if (isEmpty(input.odo)) {
    issues.push({
      level: 'error',
      code: 'odo_required',
      field: 'odo',
      message: 'ODOメーター値を入力してください',
    })
  } else if (input.odo < 0) {
    issues.push({
      level: 'error',
      code: 'invalid_number',
      field: 'odo',
      message: 'ODOメーター値は0以上で入力してください',
    })
  }
  if (isEmpty(input.fuelAmount)) {
    issues.push({
      level: 'error',
      code: 'fuel_amount_required',
      field: 'fuelAmount',
      message: '給油量を入力してください',
    })
  } else if (input.fuelAmount <= 0) {
    issues.push({
      level: 'error',
      code: 'invalid_number',
      field: 'fuelAmount',
      message: '給油量は0より大きい値で入力してください',
    })
  }
  // 金額は任意: 未入力はエラーにしない。入力された場合のみ値をチェック
  if (!isEmpty(input.totalPrice) && input.totalPrice < 0) {
    issues.push({
      level: 'error',
      code: 'invalid_number',
      field: 'totalPrice',
      message: '金額は0以上で入力してください',
    })
  }

  // --- 警告(保存はブロックしない) ---
  const futureDate = futureDateIssue(input.date, context.today)
  if (futureDate) issues.push(futureDate)

  if (!isEmpty(input.odo) && input.odo >= 0) {
    const prev = context.previousOdo
    if (prev !== null && prev !== undefined && input.odo < prev) {
      issues.push({
        level: 'warning',
        code: 'odo_reversal',
        field: 'odo',
        message: `走行距離がマイナスです(前回 ${prev.toLocaleString()} km)。入力ミスの可能性があります`,
      })
    }
  }

  if (!isEmpty(input.fuelAmount) && input.fuelAmount > 0) {
    const capacity = context.tankCapacity
    if (capacity !== null && capacity !== undefined && input.fuelAmount > capacity) {
      issues.push({
        level: 'warning',
        code: 'tank_capacity_exceeded',
        field: 'fuelAmount',
        message: `給油量がタンク容量(${capacity} L)を超えています`,
      })
    }
  }

  if (!isEmpty(input.odo) && !isEmpty(input.fuelAmount) && input.fuelAmount > 0) {
    // date も渡す: 過去日付の後追い入力でも実際の時系列位置で燃費を計算する
    const preview = previewFuelEconomy(context.existingRecords ?? [], {
      odo: input.odo,
      fuelAmount: input.fuelAmount,
      isFullTank: input.isFullTank,
      date: input.date,
    })
    if (preview && (preview.economy < ECONOMY_RANGE.min || preview.economy > ECONOMY_RANGE.max)) {
      issues.push({
        level: 'warning',
        code: 'economy_out_of_range',
        field: 'fuelAmount',
        message: `算出燃費が ${preview.economy} km/L です(通常 ${ECONOMY_RANGE.min}〜${ECONOMY_RANGE.max} km/L)。入力ミスの可能性があります`,
      })
    }
  }

  return buildResult(issues)
}

/** 車両フォーム入力(S-08。入力途中の値。未入力は null/undefined) */
export interface VehicleFormInput {
  name?: string | null
  /** 任意項目。未入力は null/undefined(エラーにはならない) */
  initialOdo?: number | null
  /** 任意項目。未入力は null/undefined(エラーにはならない) */
  tankCapacity?: number | null
}

/**
 * 車両登録・編集フォームのバリデーション(S-08)。
 * 必須は車両名のみ。登録時ODO・タンク容量は任意だが、入力された場合のみ値をチェックする
 * (登録時ODOは0以上、タンク容量は正の数)。
 */
export function validateVehicle(input: VehicleFormInput): ValidationResult {
  const issues: ValidationIssue[] = []

  if (!input.name || input.name.trim() === '') {
    issues.push({
      level: 'error',
      code: 'name_required',
      field: 'name',
      message: '車両名を入力してください',
    })
  }
  // 登録時ODOは任意: 未入力はエラーにしない。入力された場合のみ値をチェック(NaN・負値)
  if (
    input.initialOdo !== null &&
    input.initialOdo !== undefined &&
    (Number.isNaN(input.initialOdo) || input.initialOdo < 0)
  ) {
    issues.push({
      level: 'error',
      code: 'invalid_number',
      field: 'initialOdo',
      message: '登録時ODOは0以上で入力してください',
    })
  }
  // タンク容量は任意: 未入力はエラーにしない。入力された場合のみ値をチェック
  if (!isEmpty(input.tankCapacity) && input.tankCapacity <= 0) {
    issues.push({
      level: 'error',
      code: 'invalid_number',
      field: 'tankCapacity',
      message: 'タンク容量は0より大きい値で入力してください',
    })
  }

  return buildResult(issues)
}

/** メンテナンス記録入力(入力途中の値) */
export interface MaintenanceFormInput {
  /**
   * 単独の種別(従来の単一選択)。`targetKeys` を渡す場合は見ない。
   * 複数選択(F-23)の画面では `targetKeys` を使うこと
   */
  type?: string | null
  /**
   * 選択中の項目キー(**複数選択**・`logic/reminder.ts` の `maintenanceTargetKey()` の形)。
   * S-05 は同時に実施した整備をまとめて記録するため、**1件以上が必須**(F-23)。
   *
   * - 渡した場合は `type` より優先する(件数0 → エラー / 重複 → エラー)
   * - undefined(キー省略)なら従来どおり `type` を見る(既存の呼び出しはそのまま動く)
   */
  targetKeys?: readonly string[] | null
  date?: string | null
  odo?: number | null
  cost?: number | null
}

export interface MaintenanceValidationContext {
  /** 対象車両の最新給油記録などから推定した現在ODO(逆行警告に使用) */
  previousOdo?: number | null
  /** 「今日」の 'YYYY-MM-DD'(未来日付警告の基準)。省略時は端末ローカルの今日 */
  today?: string | null
}

/**
 * メンテナンス記録入力のバリデーション(S-05)。
 * 種別・ODO・日付が必須。費用は任意(0円可)。ODO警告は給油入力と同様(保存可)。
 *
 * **種別は複数選択**(F-23 同時実施): `targetKeys` を渡すと
 * 「**1件以上**」+「同じ項目を二重に含まない」を判定する。メッセージは
 * 単一選択時代の「種別を選択してください」のまま — 見出し行の
 * 「複数選択できます / 選択中◯件」で条件が自明なため(設計書 S-05)。
 */
export function validateMaintenanceRecord(
  input: MaintenanceFormInput,
  context: MaintenanceValidationContext = {},
): ValidationResult {
  const issues: ValidationIssue[] = []

  // 複数選択(targetKeys)を渡した場合はそちらが正。未指定なら従来の type を見る
  const selected = input.targetKeys ?? null
  if (selected === null ? !input.type : selected.length === 0) {
    issues.push({
      level: 'error',
      code: 'maintenance_type_required',
      field: 'type',
      message: '種別を選択してください',
    })
  }
  if (selected !== null) {
    // 1レコード = 1項目を保てないとグループの編集が成立しない(申し送り#17)
    const duplicated = duplicatedTargetKeys(selected)
    if (duplicated.length > 0) {
      issues.push({
        level: 'error',
        code: 'maintenance_type_duplicated',
        field: 'type',
        message: '同じ項目を2つ選ぶことはできません',
      })
    }
  }
  if (!input.date) {
    issues.push({
      level: 'error',
      code: 'date_required',
      field: 'date',
      message: '実施日を入力してください',
    })
  }
  if (isEmpty(input.odo)) {
    issues.push({
      level: 'error',
      code: 'odo_required',
      field: 'odo',
      message: 'ODOメーター値を入力してください',
    })
  } else if (input.odo < 0) {
    issues.push({
      level: 'error',
      code: 'invalid_number',
      field: 'odo',
      message: 'ODOメーター値は0以上で入力してください',
    })
  }
  if (!isEmpty(input.cost) && input.cost < 0) {
    issues.push({
      level: 'error',
      code: 'invalid_number',
      field: 'cost',
      message: '費用は0以上で入力してください',
    })
  }

  const futureDate = futureDateIssue(input.date, context.today)
  if (futureDate) issues.push(futureDate)

  if (!isEmpty(input.odo) && input.odo >= 0) {
    const prev = context.previousOdo
    if (prev !== null && prev !== undefined && input.odo < prev) {
      issues.push({
        level: 'warning',
        code: 'odo_reversal',
        field: 'odo',
        message: `現在の走行距離(${prev.toLocaleString()} km)より小さい値です。入力ミスの可能性があります`,
      })
    }
  }

  return buildResult(issues)
}

// ---------------------------------------------------------------------------
// リマインダー(F-12): メンテ項目 / ルールの入力(S-10a)
// ---------------------------------------------------------------------------

/**
 * ユーザー追加項目の名前の上限(S-10a)。
 * メンテ入力(S-05)の種別チップが2行に膨らまない長さ。
 * **UI の `maxLength` もこの定数を使うこと**(画面と判定で数字が食い違わないように)。
 */
export const MAX_ITEM_NAME_LENGTH = 20

/** メンテ項目フォーム入力(S-10a。未入力は null/undefined) */
export interface MaintenanceItemFormInput {
  name?: string | null
}

export interface MaintenanceItemValidationContext {
  /**
   * 同一車両の既存項目名(アーカイブ済みも含める)。重複チェックに使う。
   * 編集時は**自分自身の名前を除いて**渡すこと
   */
  existingNames?: readonly string[]
}

/**
 * メンテ項目(§5.3b)の入力チェック(S-10a)。
 * 名前は必須・20文字以内・同一車両内で重複不可(前後の空白は無視して比較する)。
 */
export function validateMaintenanceItem(
  input: MaintenanceItemFormInput,
  context: MaintenanceItemValidationContext = {},
): ValidationResult {
  const issues: ValidationIssue[] = []
  const name = (input.name ?? '').trim()

  if (name === '') {
    issues.push({
      level: 'error',
      code: 'name_required',
      field: 'name',
      message: '項目名を入力してください',
    })
  } else if ([...name].length > MAX_ITEM_NAME_LENGTH) {
    issues.push({
      level: 'error',
      code: 'name_too_long',
      field: 'name',
      message: `項目名は${MAX_ITEM_NAME_LENGTH}文字以内で入力してください`,
    })
  } else if ((context.existingNames ?? []).some((existing) => existing.trim() === name)) {
    issues.push({
      level: 'error',
      code: 'name_duplicated',
      field: 'name',
      message: '同じ名前の項目がすでにあります',
    })
  }

  return buildResult(issues)
}

/** リマインダールールフォーム入力(S-10a。未入力は null/undefined) */
export interface ReminderRuleFormInput {
  /** 距離間隔(km) */
  intervalKm?: number | null
  /** 期間間隔(月) */
  intervalMonths?: number | null
}

/**
 * 間隔が極端な値のときに警告を出す境界(画面設計書 S-10a / デザインガイド§6)。
 * **保存はブロックしない**(特殊な車両・使い方もあるため、確認だけ促す)。
 */
export const INTERVAL_SANE_RANGE = { minKm: 100, maxKm: 200_000, maxMonths: 120 } as const

/**
 * リマインダールール(§5.4)の入力チェック(S-10a)。
 * 距離・期間の**どちらか一方は必須**。どちらも正の数で、期間は月単位の整数。
 *
 * 極端な値(100km未満 / 200,000km超 / 120ヶ月超)は**警告**(保存可)。
 */
export function validateReminderRule(input: ReminderRuleFormInput): ValidationResult {
  const issues: ValidationIssue[] = []
  const km = input.intervalKm
  const months = input.intervalMonths

  if (isEmpty(km) && isEmpty(months)) {
    issues.push({
      level: 'error',
      code: 'interval_required',
      field: 'intervalKm',
      message: '距離間隔(km)と期間間隔(ヶ月)のどちらか一方は入力してください',
    })
  }
  if (!isEmpty(km) && km <= 0) {
    issues.push({
      level: 'error',
      code: 'invalid_number',
      field: 'intervalKm',
      message: '距離間隔は1km以上で入力してください',
    })
  }
  if (!isEmpty(months)) {
    if (months <= 0) {
      issues.push({
        level: 'error',
        code: 'invalid_number',
        field: 'intervalMonths',
        message: '期間間隔は1ヶ月以上で入力してください',
      })
    } else if (!Number.isInteger(months)) {
      issues.push({
        level: 'error',
        code: 'not_integer',
        field: 'intervalMonths',
        message: '期間間隔は月単位の整数で入力してください',
      })
    }
  }

  // 極端な値は警告のみ(保存可)。「入力をご確認ください」に実際の境界を添える
  if (!isEmpty(km) && km > 0) {
    if (km < INTERVAL_SANE_RANGE.minKm) {
      issues.push({
        level: 'warning',
        code: 'interval_out_of_range',
        field: 'intervalKm',
        message: `${INTERVAL_SANE_RANGE.minKm}km未満の間隔です。入力をご確認ください`,
      })
    } else if (km > INTERVAL_SANE_RANGE.maxKm) {
      issues.push({
        level: 'warning',
        code: 'interval_out_of_range',
        field: 'intervalKm',
        message: `${INTERVAL_SANE_RANGE.maxKm.toLocaleString('ja-JP')}kmを超える間隔です。入力をご確認ください`,
      })
    }
  }
  if (!isEmpty(months) && months > 0 && months > INTERVAL_SANE_RANGE.maxMonths) {
    issues.push({
      level: 'warning',
      code: 'interval_out_of_range',
      field: 'intervalMonths',
      message: `${INTERVAL_SANE_RANGE.maxMonths}ヶ月(10年)を超える間隔です。入力をご確認ください`,
    })
  }

  return buildResult(issues)
}
