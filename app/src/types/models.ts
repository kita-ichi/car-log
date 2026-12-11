/**
 * データモデル型定義
 * 参照: docs/要件定義書.md §5 データ項目定義
 *
 * - 日付は 'YYYY-MM-DD'、年月は 'YYYY-MM'、日時は ISO 8601 文字列で保持する
 *   (IndexedDB との相性・ソートの単純さを優先。文字列比較 = 時系列比較が成立する)
 */

/** 車両タイプ(§5.1 vehicleType) */
export type VehicleType = 'car' | 'motorcycle'

/** 燃料種別(§5.1 fuelType): レギュラー / ハイオク / 軽油 */
export type FuelType = 'regular' | 'premium' | 'diesel'

/**
 * メンテナンス種別(§5.3 type)— **既定の9種は固定**。
 * ユーザー追加項目(ベルト交換・ブレーキパッド等)は `type: 'other'` +
 * `customItemId`(→ `MaintenanceItem`)で表す(§5.3b / §5.4 参照)。
 */
export type MaintenanceType =
  | 'oil_change'
  | 'oil_filter'
  | 'tire_change'
  | 'tire_rotation'
  | 'shaken'
  | 'legal_inspection'
  | 'battery'
  | 'wiper'
  | 'other'

/**
 * メンテ項目(§5.3b)— **ユーザーが追加した項目のみ**を持つマスタ(F-12)。
 * 既定の9種(`MaintenanceType`)はここには入らない。
 *
 * **なぜ別テーブルか**: リマインダーは「項目ごと」に判定する必要があるが、
 * 自由記述の `typeLabel` を突き合わせキーにすると、表記ゆれ(「ベルト交換」と
 * 「ベルト 交換」)で別項目に割れる・項目名を直すと履歴との対応が切れる、という
 * 事故が起きる。**不変のID(`id`)をキーにする**ことでそれを防ぐ。
 *
 * **車両ごとに持つ**(`vehicleId` 必須): 車とバイクで必要な項目は違うため、
 * メンテ入力(S-05)の選択肢に無関係な項目を並べない。
 */
export interface MaintenanceItem extends BaseEntity {
  /** 対象車両(この車両のメンテ入力・リマインダーの選択肢に出る) */
  vehicleId: string
  /** 表示名(例: ベルト交換)。同一車両内で重複不可(前後の空白は除去して保存) */
  name: string
  /** 並び順(S-05 の選択肢・S-10 の一覧。同値なら作成順) */
  sortOrder: number
  /** 使わなくなった項目の非表示用(削除ではなくアーカイブ。記録は保持) */
  isArchived: boolean
}

/**
 * 写真の表示調整(F-22b)。写真そのものは再加工せず、**表示のたびに適用する**値。
 *
 * ヒーロー(16:9)と44pxサムネイル(1:1)という**縦横比の違う枠に同じ値を適用できる**
 * よう、枠の絶対サイズに依存しない相対値で持つ:
 *
 * - `zoom` は「その枠を覆う最小倍率(cover)」を 1 とする相対値。
 *   cover は枠ごとに計算されるので、`zoom: 1` はどの枠でも「ちょうど覆う」を意味する
 * - `focusX` / `focusY` は**はみ出した分のどこを見せるか**(CSS の `object-position` と
 *   同じ意味)。0 = 先頭側の端合わせ / 0.5 = 中央 / 1 = 末尾側の端合わせ。
 *   はみ出し量が枠ごとに違っても 0〜1 が常に「端から端まで」に対応する
 *
 * 既定値 `{ zoom: 1, focusX: 0.5, focusY: 0.5 }` は
 * `object-fit: cover; object-position: center` と**完全に一致する**。
 * そのため値を持たない既存レコード(= undefined)は既定値として扱えばよく、
 * 表示は従来どおりになる(logic/photoAdjust.ts の normalizePhotoAdjust)。
 */
export interface PhotoAdjust {
  /** 拡大率。cover を 1 とする相対値。1未満 = 枠より縮小(余白が出る) */
  zoom: number
  /** 横位置(0=左端合わせ / 0.5=中央 / 1=右端合わせ) */
  focusX: number
  /** 縦位置(0=上端合わせ / 0.5=中央 / 1=下端合わせ) */
  focusY: number
}

/** 全レコード共通フィールド(§5 冒頭) */
export interface BaseEntity {
  /** UUID */
  id: string
  /** 作成日時(ISO 8601) */
  createdAt: string
  /** 更新日時(ISO 8601) */
  updatedAt: string
}

/** 車両(§5.1) */
export interface Vehicle extends BaseEntity {
  /** car(車)/ motorcycle(バイク)。初期値: car */
  vehicleType: VehicleType
  /** 表示名(例: ノート、ジムニー、CB400) */
  name: string
  /** メーカー(プルダウン+手入力の結果を文字列で保存) */
  maker?: string
  /** 車種・型式 */
  model?: string
  /** 初度登録年月 'YYYY-MM' */
  firstRegistrationYm?: string
  /**
   * 登録時点のODO(km)。任意 — 燃費計算には不使用。
   * 設定時はODO入力チェック(逆行警告)・前回値ヒントの基準(最初の給油まで)。
   * 未設定の場合は基準なし = 最初の給油では逆行警告を出さない
   */
  initialOdo?: number
  /** 燃料種別。初期値: regular */
  fuelType: FuelType
  /** タンク容量(L)。給油量の入力チェックに利用 */
  tankCapacity?: number
  /** 車検満了日 'YYYY-MM-DD' */
  inspectionExpiry?: string
  /**
   * 愛車の写真(F-22)の最終更新日時(ISO 8601)。
   * **画像本体はここに持たない**(別テーブル `vehiclePhotos`。§ VehiclePhoto 参照)。
   * - 値があること = 写真が設定されていること。未設定なら写真なし
   * - 値が変わったら画像が差し替わったということ。UI の ObjectURL キャッシュの
   *   無効化キーに使える(vehicleRepository が自動で維持する。手で書き換えない)
   */
  photoUpdatedAt?: string
  /**
   * 写真の表示調整(F-22b)。**未設定 = 既定値(cover + center)** で、
   * 従来どおりの見え方になる。読むときは必ず
   * `normalizePhotoAdjust(vehicle.photoAdjust)`(logic/photoAdjust.ts)を通すこと。
   *
   * **写真本体(vehiclePhotos)ではなく Vehicle 側に持つ理由**:
   * - 値は数値3つで、写真を読まない一覧(`listActive()`)に載せても実質的な負荷が無い
   *   (本体と分けたのは数百KBの Blob を一覧で読まないためで、その理由はここには当たらない)
   * - 44pxサムネイル一覧は写真の **ObjectURL しか受け取っていない**(`getPhotos()` の戻り値は
   *   Map<id, VehiclePhoto> だが UI は URL だけを保持する)。Vehicle 側にあれば
   *   既存の `refreshVehicles()` 経路でそのまま全画面に届き、追加の読み出しが要らない
   * - `photoUpdatedAt` は ObjectURL のキャッシュ無効化キー(= 画像バイト列の同一性)。
   *   位置合わせを変えただけで画像を読み直させたくないので、両者は別々に更新する
   * - 写真を差し替えたときのリセットは、写真テーブルと車両行を同一トランザクションで
   *   更新している既存の `update()` がそのまま担保する
   */
  photoAdjust?: PhotoAdjust
  /** 手放した車両の非表示用(削除ではなくアーカイブ。記録は保持) */
  isArchived: boolean
}

/**
 * 愛車の写真(F-22)。車両1台につき1枚、`vehicleId` を主キーに 1:1 で持つ。
 *
 * **Vehicle 本体と別テーブルにしている理由**:
 * 車両一覧(`listActive()`)は画面表示のたびに全車両行を読むため、そこに数百KBの
 * 画像を同居させると一覧のたびに全画像をメモリに載せることになる。写真は
 * 「表示する画面が必要になったときだけ」`getPhoto()` で読む。
 *
 * 画像は保存前に長辺 1280px の JPEG へ縮小・再エンコード済み(logic/image.ts)。
 */
export interface VehiclePhoto {
  /** 対象車両ID(主キー。Vehicle と 1:1) */
  vehicleId: string
  /** 画像本体。Dexie(IndexedDB)は Blob をそのまま保存できる */
  blob: Blob
  /** 画像の MIME タイプ(通常 'image/jpeg') */
  mimeType: string
  /** バイト数(blob.size と同じ。集計・表示用に非同期読み出し無しで使えるよう持つ) */
  byteSize: number
  /** 保存されている画像の幅(px)。取得できなかった場合は未設定 */
  width?: number
  /** 保存されている画像の高さ(px)。取得できなかった場合は未設定 */
  height?: number
  /** 設定・差し替えの日時(ISO 8601。Vehicle.photoUpdatedAt と一致する) */
  updatedAt: string
}

/** 給油記録(§5.2) */
export interface FuelRecord extends BaseEntity {
  vehicleId: string
  /** 給油日 'YYYY-MM-DD' */
  date: string
  /** 給油時のODOメーター値(km) */
  odo: number
  /** 給油量(L・小数2桁) */
  fuelAmount: number
  /** 支払金額(円)。任意 — 未入力は null */
  totalPrice: number | null
  /** 単価(円/L)。金額が入力された場合のみ保持。金額未入力なら null */
  unitPrice: number | null
  /** 満タンか(燃費計算の区切り判定)。初期値: true */
  isFullTank: boolean
  /** 給油所名 */
  stationName?: string
  memo?: string
  /**
   * 算出燃費(km/L)。保存時に満タン法で計算してキャッシュする。
   * 部分給油・区間未確定・初回給油は null。
   * 記録の追加・編集・削除時にリポジトリ層が影響区間を再計算する。
   */
  fuelEconomy: number | null
}

/** メンテナンス記録(§5.3) */
export interface MaintenanceRecord extends BaseEntity {
  vehicleId: string
  type: MaintenanceType
  /**
   * type === 'other' のときの表示名。
   *
   * - `customItemId` がある場合 = **項目名の写し**(表示・CSV用のキャッシュ)。
   *   正となるのは `MaintenanceItem.name` 側で、リポジトリが自動で同期する
   *   (項目名を変更すると、その項目の記録の `typeLabel` も書き換わる)。
   *   **突き合わせキーには使わない**(キーは `customItemId`)
   * - `customItemId` が無い場合 = 旧データ・分類なしの「その他」の自由記述名
   */
  typeLabel?: string
  /**
   * ユーザー追加項目(§5.3b `MaintenanceItem`)のID。
   * **`type === 'other'` のときだけ持つ**(既定9種では常に未設定)。
   *
   * リマインダー(F-12)はこのIDで記録と突き合わせる。値が無い 'other' は
   * 「分類なしのその他」で、どのリマインダーにも紐付かない(旧データはこれ)。
   */
  customItemId?: string
  /**
   * 同時実施(1回の作業でまとめて記録した整備)の共有ID(§5.3 / F-23)。
   *
   * - **1項目 = 1レコード**で保存し、同じ作業のレコードが同じ `groupId` /
   *   `date` / `odo` / `shopName` / `memo` を共有する
   * - **1項目だけの記録は持たない**(= 従来の単独記録とまったく同じ形。
   *   既存データの変換は不要)。編集で1項目になったらキーごと外す
   *
   * **なぜ1レコードに `types[]` を持たせないか**: リマインダー(F-12)は記録の
   * `type` / `customItemId` で**項目ごとに**突き合わせて次回目安をリセットする
   * (`logic/reminder.ts`)。1レコード1項目を保てば、まとめて記録しても
   * **全項目のリマインダーが正しくリセットされる**。`types[]` 方式にすると
   * この突き合わせ・CSV・バックアップがすべて壊れる。
   *
   * **費用はグループ全体で1つ**: 表示順(チップ順)の**先頭レコードだけ**が
   * 金額を持ち、残りは null。費用集計・CSV はレコードを素朴に合計してよい
   * (非 null が1件だけなので二重計上しない)。読み出しは
   * `logic/maintenanceGroup.ts` の `readWorkCost()` を通すこと。
   */
  groupId?: string
  /** 実施日 'YYYY-MM-DD' */
  date: string
  /** 実施時ODO(km) */
  odo: number
  /**
   * 費用(円)。0円可・不明(null)許容。
   * 同時実施(`groupId`)では**先頭レコードだけ**が金額を持ち、残りは null
   * (費用0円 = 「先頭 0・残り null」/ 未入力 = 「全部 null」)。
   */
  cost: number | null
  /** 実施店舗 */
  shopName?: string
  /** 交換部品・銘柄など */
  memo?: string
}

/**
 * リマインダールール(§5.4)【フェーズ2・F-12】
 *
 * 1車両 × 1項目につき1件(同じ対象のルールは重複して作れない)。
 * 次回目安(nextDueOdo / nextDueDate)は保存せず、同項目の最新メンテ記録から
 * 都度算出する(`logic/reminder.ts` の `evaluateReminders`)。
 */
export interface ReminderRule extends BaseEntity {
  vehicleId: string
  /** 対象のメンテ種別。ユーザー追加項目を対象にする場合は 'other' + customItemId */
  maintenanceType: MaintenanceType
  /**
   * ユーザー追加項目(§5.3b)を対象にする場合のID。
   * **`maintenanceType === 'other'` のときは必須**(分類なしの「その他」は
   * 複数の項目が混ざるため、リマインダーの対象にできない)。
   */
  customItemId?: string
  /** 距離間隔(km)。intervalMonths と少なくとも一方は必須 */
  intervalKm?: number
  /** 期間間隔(月) */
  intervalMonths?: number
  isEnabled: boolean
}

/** アプリ設定(端末に保存し起動時に復元する) */
export interface AppSettings {
  /** 選択中の車両ID(未選択・未登録時は null) */
  selectedVehicleId: string | null
  /** 最後にJSONバックアップを書き出した日時(ISO 8601)。未実施は null(S-09 に表示) */
  lastBackupAt: string | null
  /**
   * 既定のリマインダールール(§6.2 の既定値表)を**シード済みの車両ID**(F-12)。
   *
   * 「1台につき一度だけシードする」ための印。ルールの有無では判定できない
   * (ユーザーが全部削除した車両に、起動のたびに既定ルールが復活してしまう)。
   *
   * **バックアップに必ず含める**(インポート/F-15 でも復元すること)。
   * この印を失うと復元後に再シードが走り、**ユーザーが削除した既定ルールが
   * 復活する**。旧バージョンのバックアップにはキーが無く、その場合は空配列
   * (= 未シード)として扱う。
   */
  reminderSeededVehicleIds: string[]
  /**
   * **車両タイプごとの既定メンテ項目**(§6.2b)を**シード済みの車両ID**(F-12b)。
   *
   * `reminderSeededVehicleIds`(既定の種別ルール)とは**別の印**にする。
   * シードの**世代が違う**ためで、既定ルールの印はすでに全車両に付いており、
   * それを流用すると**既存のバイクには既定項目が1つも入らない**(印が付いている
   * = シード済みと見なされる)。印を世代ごとに分けておけば、後から既定値を
   * 足すときも同じやり方で遡れる。
   *
   * 約束は `reminderSeededVehicleIds` と同じ:
   * - **項目の有無では判定しない**(ユーザーが削除した項目が起動のたびに復活する)
   * - **バックアップに必ず含める**(インポート/F-15 でも復元すること)。
   *   旧バージョンのバックアップにはキーが無く、その場合は空配列(= 未シード)
   *
   * **既定項目を持たない車両タイプ(車)には印を付けない**。後からバイクに
   * 変えたときにシードできるようにするため(作る物が無い車両に印を付けても
   * 意味がなく、付けると型変更後に何も入らなくなる)。
   */
  itemSeededVehicleIds: string[]
}
