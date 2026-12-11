/**
 * アプリ全体の状態管理:
 * - 軽量ルーティング(自前。URL同期なしの画面スタック最小実装)
 * - 車両一覧・選択中車両(settingsRepository で永続化 — S-11)
 * - トースト / 車両切り替えシートの開閉
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { MaintenanceType, Vehicle } from '../types/models'
import { reminderRepository, settingsRepository, vehicleRepository } from '../db/repositories'

/** メンテ入力(S-05)を開くときの種別プリセット(リマインダーからの導線) */
export interface MaintPreset {
  type: MaintenanceType
  /** ユーザー追加項目のときだけ(type: 'other' と組で使う) */
  customItemId?: string
}

/** 画面定義(docs/design/画面設計書.md の S-xx に対応) */
export type Route =
  | { name: 'home' } // S-01
  | { name: 'fuel-new' } // S-02
  | { name: 'fuel-list' } // S-03
  | { name: 'fuel-detail'; id: string } // S-04
  /**
   * S-05 メンテ入力。
   * `preset` = 種別を選択済みで開く(ホームのリマインダーバー / S-10a の導線)。
   * `from` = ✕ の戻り先(呼び出し元。既定は S-06 メンテ履歴)
   */
  | { name: 'maint-new'; preset?: MaintPreset; from?: 'home' | 'reminders' }
  | { name: 'maint-list' } // S-06
  | { name: 'maint-detail'; id: string } // S-06 詳細・編集
  | { name: 'graph' } // S-07
  | { name: 'vehicles'; openForm?: boolean } // S-08
  | { name: 'settings' } // S-09
  | { name: 'reminders' } // S-10 リマインダー設定
  /** S-10a 項目の追加・編集(全画面シート)。ruleId 省略 = 追加 */
  | { name: 'reminder-item'; ruleId?: string }

export type TabName = 'home' | 'fuel' | 'maint' | 'settings'

/** タブ対応(§0.1): ホーム=S-01 / 給油=S-03 / メンテ=S-06 / 設定=S-09 */
export const routeTab = (route: Route): TabName => {
  switch (route.name) {
    case 'home':
      return 'home'
    case 'fuel-new':
    case 'fuel-list':
    case 'fuel-detail':
    case 'graph':
      return 'fuel'
    case 'maint-new':
    case 'maint-list':
    case 'maint-detail':
      return 'maint'
    case 'vehicles':
    case 'settings':
    case 'reminders':
    case 'reminder-item':
      return 'settings'
  }
}

/** 入力・詳細画面はタブバー非表示のモーダル扱い(§0.1) */
export const isModalRoute = (route: Route): boolean =>
  route.name === 'fuel-new' ||
  route.name === 'fuel-detail' ||
  route.name === 'maint-new' ||
  route.name === 'maint-detail' ||
  route.name === 'reminder-item'

interface AppContextValue {
  /** 初期ロード(車両・選択状態の復元)完了か */
  ready: boolean
  /** 起動時のDBオープン・読込に失敗したか(true ならエラー画面を表示) */
  initError: boolean
  route: Route
  navigate: (route: Route) => void
  vehicles: Vehicle[]
  selectedVehicle: Vehicle | null
  /** 車両を切り替えて永続化する(S-11)。戻り値: 切り替え後の車両 */
  selectVehicle: (id: string) => Promise<Vehicle | null>
  /** 車両の追加・編集・アーカイブ後に一覧を再読込する */
  refreshVehicles: () => Promise<Vehicle[]>
  /**
   * 起動時の既定ルール補完シード(F-12 §5.3c (1))の完了を待つ。
   * ホーム(S-01)は**ヒーローの数値と同じタイミングでリマインダーバーを描く**ため、
   * 自分のデータ読み込みと一緒にこれを待つ(CTAを二度動かさない)。
   * 失敗しても reject しない(判定0件として描画を続ける)。
   */
  waitForReminderSeed: () => Promise<void>
  showToast: (message: string) => void
  toast: { message: string; visible: boolean }
  vehicleSheetOpen: boolean
  openVehicleSheet: () => void
  closeVehicleSheet: () => void
}

const AppContext = createContext<AppContextValue | null>(null)

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false)
  const [initError, setInitError] = useState(false)
  const [route, setRoute] = useState<Route>({ name: 'home' })
  const [vehicles, setVehicles] = useState<Vehicle[]>([])
  const [selectedVehicleId, setSelectedVehicleId] = useState<string | null>(null)
  const [toast, setToast] = useState({ message: '', visible: false })
  const [vehicleSheetOpen, setVehicleSheetOpen] = useState(false)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 既定ルールの補完シードの完了通知(解決だけする promise。reject はしない)
  const seedRef = useRef<{ promise: Promise<void>; resolve: () => void } | null>(null)
  if (seedRef.current === null) {
    let resolve: () => void = () => {}
    const promise = new Promise<void>((r) => {
      resolve = r
    })
    seedRef.current = { promise, resolve }
  }
  const waitForReminderSeed = useCallback(() => seedRef.current!.promise, [])

  // 起動時: 車両一覧と選択中車両を復元。車両0台なら車両登録(S-08)から開始(オンボーディング)
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [list, savedId] = await Promise.all([
          vehicleRepository.listActive(),
          settingsRepository.getSelectedVehicleId(),
        ])
        if (cancelled) return
        setVehicles(list)
        if (list.length === 0) {
          setRoute({ name: 'vehicles', openForm: true })
        } else {
          const valid = savedId !== null && list.some((v) => v.id === savedId)
          const id = valid ? savedId : list[0].id
          setSelectedVehicleId(id)
          if (!valid) void settingsRepository.setSelectedVehicleId(id)
        }
        setReady(true)
      } catch (err) {
        // IndexedDB が開けない(プライベートモード等)と reject する。白画面のまま
        // にせずエラー画面(App.tsx)へフォールバックする
        console.error('起動時のデータ読込に失敗:', err)
        if (!cancelled) setInitError(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  // 既定値の補完シード(F-12 §5.3c (1) / F-12b §6.2b): **実装前に登録済みの車両にも
  // 遡って**一度だけ既定ルールと既定項目を入れる。何度呼んでも二重にならない(印で管理)。
  // ルールと項目は**別々の印**なので、既定ルールだけシード済みの古い車両にも
  // 既定項目(バイクのタイヤ前後・駆動系など)が後から入る。
  // 起動(ready)を待たせないために初期ロードの後に流し、失敗しても画面は壊さない。
  useEffect(() => {
    if (!ready && !initError) return
    if (initError) {
      seedRef.current?.resolve()
      return
    }
    void reminderRepository
      .ensureDefaultsForAllVehicles()
      .catch((err) => {
        // シードできなくても既存のルールでの判定は動く(白画面にしない)
        console.error('リマインダー既定値の補完に失敗:', err)
      })
      .finally(() => seedRef.current?.resolve())
  }, [ready, initError])

  const navigate = useCallback((next: Route) => {
    setRoute(next)
  }, [])

  const refreshVehicles = useCallback(async (): Promise<Vehicle[]> => {
    const list = await vehicleRepository.listActive()
    setVehicles(list)
    // 選択中車両がアーカイブ等で消えた場合は先頭車両へフォールバック
    // (永続化などの副作用は state updater の外で行う — StrictMode で二重実行されるため)
    const keep = selectedVehicleId !== null && list.some((v) => v.id === selectedVehicleId)
    if (!keep) {
      const fallback = list[0]?.id ?? null
      setSelectedVehicleId(fallback)
      await settingsRepository.setSelectedVehicleId(fallback)
    }
    return list
  }, [selectedVehicleId])

  const selectVehicle = useCallback(
    async (id: string): Promise<Vehicle | null> => {
      setSelectedVehicleId(id)
      await settingsRepository.setSelectedVehicleId(id)
      const vehicle = vehicles.find((v) => v.id === id) ?? (await vehicleRepository.getById(id)) ?? null
      return vehicle
    },
    [vehicles],
  )

  const showToast = useCallback((message: string) => {
    setToast({ message, visible: true })
    if (toastTimer.current !== null) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => {
      setToast((t) => ({ ...t, visible: false }))
    }, 2200)
  }, [])

  const openVehicleSheet = useCallback(() => setVehicleSheetOpen(true), [])
  const closeVehicleSheet = useCallback(() => setVehicleSheetOpen(false), [])

  const selectedVehicle = useMemo(
    () => vehicles.find((v) => v.id === selectedVehicleId) ?? null,
    [vehicles, selectedVehicleId],
  )

  const value = useMemo<AppContextValue>(
    () => ({
      ready,
      initError,
      route,
      navigate,
      vehicles,
      selectedVehicle,
      selectVehicle,
      refreshVehicles,
      waitForReminderSeed,
      showToast,
      toast,
      vehicleSheetOpen,
      openVehicleSheet,
      closeVehicleSheet,
    }),
    [
      ready,
      initError,
      route,
      navigate,
      vehicles,
      selectedVehicle,
      selectVehicle,
      refreshVehicles,
      waitForReminderSeed,
      showToast,
      toast,
      vehicleSheetOpen,
      openVehicleSheet,
      closeVehicleSheet,
    ],
  )

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp は AppProvider の内側で使用してください')
  return ctx
}
