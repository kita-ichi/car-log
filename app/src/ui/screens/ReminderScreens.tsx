/**
 * S-10 リマインダー設定 / S-10a 項目の追加・編集(F-12・フェーズ2)
 *
 * - S-10: 車両1台分のルール一覧(既定の項目 / 追加した項目 / オフにした項目)。
 *   行タップ=編集シート、右端スイッチ=その場でオン/オフ(画面遷移しない)
 * - S-10a: 項目名(候補チップで名前+推奨間隔を一括入力)・距離km・期間ヶ月・
 *   ホームでお知らせする・前回の実施(表示のみ)・削除
 *
 * 判定・文言は logic/ の純粋関数に委譲する(UI側で再実装しない):
 *   判定 = logic/reminder.ts(リポジトリ経由)/ 文言・優先順 = logic/reminderDisplay.ts
 */
import { useEffect, useMemo, useState } from 'react'
import type {
  MaintenanceItem,
  MaintenanceRecord,
  MaintenanceType,
  ReminderRule,
} from '../../types/models'
import {
  maintenanceItemRepository,
  maintenanceRepository,
  reminderRepository,
} from '../../db/repositories'
import { MAINTENANCE_TYPE_LABELS, maintenanceTargetLabel } from '../../logic/labels'
import { summarizeReminders, type ReminderJudgement } from '../../logic/reminder'
import {
  formatLastDone,
  formatReminderInterval,
  formatReminderIntervalLine,
  formatReminderRemaining,
  reminderCountParts,
} from '../../logic/reminderDisplay'
import {
  INTERVAL_KM_CHOICES,
  INTERVAL_MONTH_CHOICES,
  availableBuiltinTargets,
  availableItemPresets,
} from '../../logic/reminderPresets'
import {
  MAX_ITEM_NAME_LENGTH,
  validateMaintenanceItem,
  validateReminderRule,
} from '../../logic/validation'
import { useApp, type MaintPreset } from '../AppContext'
import { ConfirmDialog, ModalAppBar, TargetVehicleRow, WarnChips } from '../components'
import { ChevronRightIcon } from '../icons'
import { ReminderStatusBadge } from '../reminders'
import { fmtKm } from '../format'

/** ルールの対象(既定種別 / ユーザー追加項目)を取り出す */
const ruleTargetOf = (rule: ReminderRule): MaintPreset => ({
  type: rule.maintenanceType,
  ...(rule.customItemId ? { customItemId: rule.customItemId } : {}),
})

/* ================================================== S-10 リマインダー設定 */

/** ルール行(デザインガイド 5.16.4)。行本体=編集 / 右端スイッチ=オン切替 */
function ReminderRuleRow({
  rule,
  judgement,
  label,
  onEdit,
  onToggle,
}: {
  rule: ReminderRule
  /** 有効なルールの判定結果。オフのルールは判定しないので null */
  judgement: ReminderJudgement | null
  label: string
  onEdit: () => void
  onToggle: (next: boolean) => void
}) {
  // オフの行は状況を書かない(判定していない行に残りを出さない。5.16.4)
  const status = judgement?.status ?? null
  const edgeClass = status === 'overdue' || status === 'soon' ? ` ${status}` : ''
  return (
    <div className={`rem-row${edgeClass}`}>
      <span className="edge" aria-hidden="true" />
      <button
        type="button"
        className="rem-row-main"
        onClick={onEdit}
        aria-label={`${label}${
          judgement ? ` ${formatReminderRemaining(judgement, 'list')}` : ''
        }。設定を編集する`}
      >
        <div className="r1">
          <span className="nm">{label}</span>
          {status !== null && <ReminderStatusBadge status={status} />}
        </div>
        <div className="r2 num">
          {judgement !== null
            ? formatReminderRemaining(judgement, 'list')
            : `${formatReminderInterval(rule)}(オフ中は判定しません)`}
        </div>
        {judgement !== null && (
          <div className="r3 num">{formatReminderIntervalLine(rule, judgement)}</div>
        )}
      </button>
      <span className="sw-cell">
        <span className="switch">
          <input
            type="checkbox"
            checked={rule.isEnabled}
            onChange={(e) => onToggle(e.target.checked)}
            aria-label={`${label}のお知らせ`}
          />
          <span className="knob" />
        </span>
      </span>
    </div>
  )
}

export function ReminderSettingsScreen() {
  const { selectedVehicle, navigate, showToast } = useApp()
  const [rules, setRules] = useState<ReminderRule[]>([])
  const [items, setItems] = useState<MaintenanceItem[]>([])
  const [judgements, setJudgements] = useState<ReminderJudgement[]>([])
  const [loaded, setLoaded] = useState(false)
  /** 連打でトグルが競合しないように保存中は受け付けない */
  const [busy, setBusy] = useState(false)

  const vehicleId = selectedVehicle?.id ?? null

  const load = async (id: string) => {
    const [ruleList, itemList, status] = await Promise.all([
      // 車両タイプに当てはまらない既定種別は出さない(バイクのタイヤ交換・ワイパー交換)。
      // その種別の記録があるルールは残る(判定も同じ絞り込み)
      reminderRepository.listVisibleByVehicle(id),
      maintenanceItemRepository.listByVehicle(id, { includeArchived: true }),
      reminderRepository.evaluateForVehicle(id),
    ])
    return { ruleList, itemList, judgements: status.judgements }
  }

  useEffect(() => {
    if (vehicleId === null) return
    let cancelled = false
    void (async () => {
      try {
        const data = await load(vehicleId)
        if (cancelled) return
        setRules(data.ruleList)
        setItems(data.itemList)
        setJudgements(data.judgements)
        setLoaded(true)
      } catch (err) {
        console.error('リマインダー設定の読込に失敗:', err)
        if (!cancelled) setLoaded(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [vehicleId])

  const judgementByRule = useMemo(
    () => new Map(judgements.map((j) => [j.ruleId, j])),
    [judgements],
  )
  // 件数サマリ(超過 / そろそろ / 未記録)。0件の種類は省略し、全部0なら行ごと出さない
  const summary = useMemo(
    () => reminderCountParts(summarizeReminders(judgements)),
    [judgements],
  )

  /** 項目の追加順(sortOrder)でユーザー追加ルールを並べる */
  const itemOrder = useMemo(() => {
    const map = new Map<string, number>()
    items.forEach((item, index) => map.set(item.id, item.sortOrder * 1000 + index))
    return map
  }, [items])

  const labelOf = (rule: ReminderRule) => maintenanceTargetLabel(ruleTargetOf(rule), items)

  // セクション分け(§S-10): 既定の項目 / 追加した項目 / オフにした項目
  const builtinRules = rules.filter((r) => r.isEnabled && !r.customItemId)
  const customRules = rules
    .filter((r) => r.isEnabled && r.customItemId)
    .sort(
      (a, b) =>
        (itemOrder.get(a.customItemId!) ?? 0) - (itemOrder.get(b.customItemId!) ?? 0),
    )
  const offRules = rules.filter((r) => !r.isEnabled)
  const hasUnknown = judgements.some((j) => j.status === 'unknown')

  const handleToggle = async (rule: ReminderRule, next: boolean) => {
    if (busy || vehicleId === null) return
    setBusy(true)
    try {
      await reminderRepository.setEnabled(rule.id, next)
      const data = await load(vehicleId)
      setRules(data.ruleList)
      setItems(data.itemList)
      setJudgements(data.judgements)
      // オフにした行は下のセクションへ移動する(並び替わるのでトーストで結果を伝える)
      showToast(`${labelOf(rule)}のお知らせを${next ? 'オン' : 'オフ'}にしました`)
    } catch (err) {
      console.error('リマインダーの有効/無効の切り替えに失敗:', err)
      showToast('変更に失敗しました。もう一度お試しください')
    } finally {
      setBusy(false)
    }
  }

  const renderRow = (rule: ReminderRule) => (
    <ReminderRuleRow
      key={rule.id}
      rule={rule}
      judgement={judgementByRule.get(rule.id) ?? null}
      label={labelOf(rule)}
      onEdit={() => navigate({ name: 'reminder-item', ruleId: rule.id })}
      onToggle={(next) => void handleToggle(rule, next)}
    />
  )

  return (
    <section className="screen">
      <ModalAppBar
        title="リマインダー設定"
        icon="back"
        onClose={() => navigate({ name: 'settings' })}
      />

      <div className="body-pad" style={{ gap: 16 }}>
        {/* 対象車両(タップで S-11。切り替えてもこの画面のまま一覧が差し替わる) */}
        <TargetVehicleRow />

        {summary.length > 0 && (
          <div className="rem-summary num">
            {summary.map((part) => (
              <span key={part.key} className={part.key}>
                {part.text}
              </span>
            ))}
          </div>
        )}

        {builtinRules.length > 0 && (
          <div>
            <h2 className="card-h" style={{ margin: '0 4px 8px' }}>
              既定の項目
            </h2>
            <div className="list">{builtinRules.map(renderRow)}</div>
          </div>
        )}

        <div>
          <h2 className="card-h" style={{ margin: '0 4px 8px' }}>
            追加した項目({customRules.length})
          </h2>
          <div className="list">
            {customRules.map(renderRow)}
            <button
              className="row"
              onClick={() => navigate({ name: 'reminder-item' })}
              disabled={!loaded}
            >
              <span className="grow rem-add">+ 項目を追加</span>
              <ChevronRightIcon size={18} className="chev" />
            </button>
          </div>
        </div>

        {offRules.length > 0 && (
          <div>
            <h2 className="card-h" style={{ margin: '0 4px 8px' }}>
              オフにした項目({offRules.length})
            </h2>
            <div className="list">{offRules.map(renderRow)}</div>
          </div>
        )}

        <p className="rem-note">
          お知らせはホーム画面に表示されます(端末のプッシュ通知は行いません)。走行距離の判定は最新の給油記録のODOを基準にします。
          {hasUnknown && '前回の実施を1回記録すると、次回の目安が出ます。'}
        </p>
        <div style={{ height: 24 }} />
      </div>
    </section>
  )
}

/* ================================================== S-10a 項目の追加・編集 */

interface ItemFormState {
  name: string
  /** 既定種別のルールを作る/編集するときの種別(null = ユーザー追加項目) */
  builtinType: MaintenanceType | null
  km: string
  months: string
  /** 「ホームでお知らせする」 */
  enabled: boolean
}

const EMPTY_FORM: ItemFormState = {
  name: '',
  builtinType: null,
  km: '',
  months: '',
  enabled: true,
}

const toNum = (s: string): number | null => (s.trim() === '' ? null : Number(s))

/** 既定8種のラベルと一致する名前か(既定の項目は自由入力で作らせない) */
const builtinLabelMatch = (name: string): MaintenanceType | null => {
  const trimmed = name.trim()
  const hit = (Object.keys(MAINTENANCE_TYPE_LABELS) as MaintenanceType[]).find(
    (type) => type !== 'other' && MAINTENANCE_TYPE_LABELS[type] === trimmed,
  )
  return hit ?? null
}

export function ReminderItemScreen({ ruleId }: { ruleId?: string }) {
  const { selectedVehicle, navigate, showToast } = useApp()
  const [form, setForm] = useState<ItemFormState>(EMPTY_FORM)
  const [rule, setRule] = useState<ReminderRule | null>(null)
  const [item, setItem] = useState<MaintenanceItem | null>(null)
  const [items, setItems] = useState<MaintenanceItem[]>([])
  const [rules, setRules] = useState<ReminderRule[]>([])
  const [lastRecord, setLastRecord] = useState<MaintenanceRecord | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)

  const editing = ruleId !== undefined
  const vehicleId = selectedVehicle?.id ?? null

  useEffect(() => {
    if (vehicleId === null) return
    let cancelled = false
    void (async () => {
      try {
        const [itemList, ruleList, target] = await Promise.all([
          maintenanceItemRepository.listByVehicle(vehicleId, { includeArchived: true }),
          reminderRepository.listByVehicle(vehicleId),
          ruleId !== undefined ? reminderRepository.getById(ruleId) : Promise.resolve(undefined),
        ])
        if (cancelled) return
        setItems(itemList)
        setRules(ruleList)
        if (ruleId !== undefined) {
          if (!target) {
            navigate({ name: 'reminders' })
            return
          }
          const own = target.customItemId
            ? (itemList.find((i) => i.id === target.customItemId) ?? null)
            : null
          setRule(target)
          setItem(own)
          setForm({
            name: own?.name ?? MAINTENANCE_TYPE_LABELS[target.maintenanceType],
            builtinType: target.customItemId ? null : target.maintenanceType,
            km: target.intervalKm !== undefined ? String(target.intervalKm) : '',
            months: target.intervalMonths !== undefined ? String(target.intervalMonths) : '',
            enabled: target.isEnabled,
          })
          // 前回の実施(表示のみ)。項目ごとに突き合わせる(「その他」に混ざらない)
          const latest = await maintenanceRepository.latestByTarget(vehicleId, {
            type: target.maintenanceType,
            ...(target.customItemId ? { customItemId: target.customItemId } : {}),
          })
          if (!cancelled) setLastRecord(latest ?? null)
        }
        if (!cancelled) setLoaded(true)
      } catch (err) {
        console.error('リマインダー項目の読込に失敗:', err)
        if (!cancelled) setLoaded(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [vehicleId, ruleId, navigate])

  // --- バリデーション(§5.3c (4)。既存名は「自分以外」を渡す) ---
  const otherNames = items.filter((i) => i.id !== item?.id).map((i) => i.name)
  const nameResult = validateMaintenanceItem({ name: form.name }, { existingNames: otherNames })
  const intervalResult = validateReminderRule({
    intervalKm: toNum(form.km),
    intervalMonths: toNum(form.months),
  })
  /** 自由入力の名前が既定種別と同名(候補チップから選ぶよう促す) */
  const builtinConflict =
    form.builtinType === null ? builtinLabelMatch(form.name) : null
  const canSave =
    nameResult.canSave && intervalResult.canSave && builtinConflict === null && !saving

  const missingNote = (): string | null => {
    const needName = form.name.trim() === ''
    const needInterval = toNum(form.km) === null && toNum(form.months) === null
    if (needName && needInterval) {
      return 'あと2項目(項目名と、距離・期間のどちらか一方が必要です)'
    }
    if (needName) return 'あと1項目(項目名を入力してください)'
    if (needInterval) return 'あと1項目(距離・期間のどちらか一方は必須)'
    return null
  }

  /** 入力があるか(✕ の破棄確認に使う) */
  const dirty = editing
    ? rule !== null &&
      (form.name !== (item?.name ?? MAINTENANCE_TYPE_LABELS[rule.maintenanceType]) ||
        form.km !== (rule.intervalKm !== undefined ? String(rule.intervalKm) : '') ||
        form.months !== (rule.intervalMonths !== undefined ? String(rule.intervalMonths) : '') ||
        form.enabled !== rule.isEnabled)
    : form.name.trim() !== '' || form.km.trim() !== '' || form.months.trim() !== ''

  const close = () => navigate({ name: 'reminders' })
  const requestClose = () => (dirty ? setConfirmDiscard(true) : close())

  const nameError = builtinConflict
    ? `「${MAINTENANCE_TYPE_LABELS[builtinConflict]}」は既定の項目です。上の「よく使う項目」から選んでください`
    : (nameResult.errors.find((e) => e.code === 'name_duplicated' || e.code === 'name_too_long')
        ?.message ?? null)

  const handleSave = async () => {
    if (!canSave || vehicleId === null) return
    setSaving(true)
    const intervals = { intervalKm: toNum(form.km), intervalMonths: toNum(form.months) }
    const name = form.name.trim()
    try {
      if (editing && rule !== null) {
        // 改名は履歴との対応を壊さない(突き合わせは customItemId。申し送り#1)。
        // 記録側の typeLabel はリポジトリが追従させる
        if (item !== null && name !== item.name) {
          await maintenanceItemRepository.update(item.id, { name })
        }
        await reminderRepository.update(rule.id, { ...intervals, isEnabled: form.enabled })
        showToast(`${name} を保存しました(${formatReminderInterval(intervals)})`)
      } else if (form.builtinType !== null) {
        // 候補チップの既定種別(例: タイヤ交換)は**既定種別ルール**として作る
        // (カスタム項目を増やさない。S-05 の既存チップがそのままリセット条件になる)
        await reminderRepository.create({
          vehicleId,
          maintenanceType: form.builtinType,
          ...intervals,
          isEnabled: form.enabled,
        })
        showToast(`${name} を追加しました(${formatReminderInterval(intervals)})`)
      } else {
        const created = await maintenanceItemRepository.create({ vehicleId, name })
        try {
          await reminderRepository.create({
            vehicleId,
            maintenanceType: 'other',
            customItemId: created.id,
            ...intervals,
            isEnabled: form.enabled,
          })
        } catch (err) {
          // ルールを作れなかったら項目も残さない(記録0件なので完全に消える)
          await maintenanceItemRepository.remove(created.id).catch(() => {})
          throw err
        }
        showToast(`${name} を追加しました(${formatReminderInterval(intervals)})`)
      }
      close()
    } catch (err) {
      console.error('リマインダー項目の保存に失敗:', err)
      showToast('保存に失敗しました。もう一度お試しください')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    if (item === null) return
    try {
      const result = await maintenanceItemRepository.discard(item.id)
      setConfirmDelete(false)
      showToast(
        result.deleted
          ? `${item.name} を削除しました`
          : `${item.name} のリマインダーを削除しました(記録${result.recordCount}件は残ります)`,
      )
      close()
    } catch (err) {
      console.error('リマインダー項目の削除に失敗:', err)
      setConfirmDelete(false)
      showToast('削除に失敗しました。もう一度お試しください')
    }
  }

  /**
   * 候補チップ(追加時のみ)。先頭に「既定の種別でルールが無いもの」。
   * 車両タイプに当てはまらない既定種別(バイクのタイヤ交換)は候補に出さない。
   */
  const vehicleType = selectedVehicle?.vehicleType ?? 'car'
  const builtinCandidates = availableBuiltinTargets(rules, vehicleType)
  const presets = availableItemPresets(
    vehicleType,
    items.map((i) => i.name),
  )
  /** 既定の項目名は変更できない(表示のみ) */
  const nameReadOnly = form.builtinType !== null

  return (
    <section className="screen">
      <ModalAppBar
        title={editing ? '項目を編集' : '項目を追加'}
        icon="close"
        onClose={requestClose}
      />

      <div className="body-pad" style={{ gap: 12 }}>
        {/* 対象車両は表示のみ(別車両へ誤って追加するのを防ぐ) */}
        <TargetVehicleRow vehicle={selectedVehicle} />

        <div className="field">
          <label htmlFor="rem-name">
            項目名 <span className="req">*</span>
          </label>
          <input
            id="rem-name"
            type="text"
            className="txt"
            placeholder="例: ベルト交換"
            maxLength={MAX_ITEM_NAME_LENGTH}
            value={form.name}
            readOnly={nameReadOnly}
            style={nameReadOnly ? { color: 'var(--c-sub)' } : undefined}
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
          />
          {nameReadOnly && (
            <div className="hint">既定の項目名は変更できません(間隔は変更できます)</div>
          )}
          {nameError !== null && <div className="err">{nameError}</div>}

          {!editing && (
            <>
              <p className="rem-chip-label">よく使う項目:</p>
              <div className="rem-chip-grid">
                {/* 既定種別でルールが無いもの(タップで既定種別ルールを作る) */}
                {builtinCandidates.map((candidate) => (
                  <button
                    key={candidate.type}
                    type="button"
                    className={`chip${form.builtinType === candidate.type ? ' active' : ''}`}
                    onClick={() =>
                      setForm((f) =>
                        f.builtinType === candidate.type
                          ? { ...f, name: '', builtinType: null }
                          : { ...f, name: candidate.name, builtinType: candidate.type },
                      )
                    }
                  >
                    {candidate.name}
                  </button>
                ))}
                {presets.map((preset) => (
                  <button
                    key={preset.name}
                    type="button"
                    className={`chip${
                      form.builtinType === null && form.name === preset.name ? ' active' : ''
                    }`}
                    /* 名前と推奨間隔を同時に埋める(その後の手修正は自由) */
                    onClick={() =>
                      setForm((f) => ({
                        ...f,
                        name: preset.name,
                        builtinType: null,
                        km: preset.intervalKm !== undefined ? String(preset.intervalKm) : '',
                        months:
                          preset.intervalMonths !== undefined ? String(preset.intervalMonths) : '',
                      }))
                    }
                  >
                    {preset.name}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="field">
          <label htmlFor="rem-km">
            距離間隔 <span className="opt">任意</span>
          </label>
          <div className="inrow">
            <input
              id="rem-km"
              type="number"
              inputMode="numeric"
              className="num-lg"
              placeholder="—"
              value={form.km}
              onChange={(e) => setForm((f) => ({ ...f, km: e.target.value }))}
            />
            <span className="unit">km</span>
          </div>
          <div className="rem-chip-grid" style={{ marginTop: 8 }}>
            {INTERVAL_KM_CHOICES.map((km) => (
              <button
                key={km}
                type="button"
                className={`chip num${form.km === String(km) ? ' active' : ''}`}
                onClick={() => setForm((f) => ({ ...f, km: String(km) }))}
              >
                {fmtKm(km)}
              </button>
            ))}
          </div>
          <WarnChips warnings={intervalResult.warnings} field="intervalKm" />
        </div>

        <div className="field">
          <label htmlFor="rem-months">
            期間間隔 <span className="opt">任意</span>
          </label>
          <div className="inrow">
            <input
              id="rem-months"
              type="number"
              inputMode="numeric"
              className="num-lg"
              placeholder="—"
              value={form.months}
              onChange={(e) => setForm((f) => ({ ...f, months: e.target.value }))}
            />
            <span className="unit">ヶ月</span>
          </div>
          <div className="rem-chip-grid" style={{ marginTop: 8 }}>
            {INTERVAL_MONTH_CHOICES.map((m) => (
              <button
                key={m}
                type="button"
                className={`chip num${form.months === String(m) ? ' active' : ''}`}
                onClick={() => setForm((f) => ({ ...f, months: String(m) }))}
              >
                {m}
              </button>
            ))}
          </div>
          <WarnChips warnings={intervalResult.warnings} field="intervalMonths" />
        </div>

        <p className="rem-note">
          距離・期間はどちらか一方でOKです。両方入れた場合は、先に到達した方が期限になります。
        </p>

        {/* 「有効/無効」ではなく何が起きるかで書く */}
        <div className="switchrow">
          <div className="grow">
            <div className="t">ホームでお知らせする</div>
            <div className="sub">
              {form.enabled
                ? '「そろそろ」「超過」のときホームに表示します'
                : 'オフの間は判定せず、ホームにも出しません'}
            </div>
          </div>
          <span className="switch">
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={(e) => setForm((f) => ({ ...f, enabled: e.target.checked }))}
              aria-label="ホームでお知らせする"
            />
            <span className="knob" />
          </span>
        </div>

        {/* 前回の実施(編集時のみ・表示のみ。メンテ記録から自動) */}
        {editing && loaded && (
          <div className="setrow-note" style={{ padding: '0 4px' }}>
            {lastRecord !== null ? (
              <span className="num">
                前回の実施: {formatLastDone(lastRecord)}(メンテ記録から自動)
              </span>
            ) : (
              <>
                <div>前回の実施: 記録がありません</div>
                <button
                  className="link"
                  style={{ marginTop: 4 }}
                  onClick={() =>
                    rule !== null &&
                    navigate({
                      name: 'maint-new',
                      preset: ruleTargetOf(rule),
                      from: 'reminders',
                    })
                  }
                >
                  前回の実施を記録する
                </button>
              </>
            )}
          </div>
        )}

        {/* 削除はユーザー追加項目の編集時のみ。既定の項目は注記でオフを案内する */}
        {editing && item !== null && (
          <button className="btn danger-text" onClick={() => setConfirmDelete(true)}>
            この項目を削除する
          </button>
        )}
        {editing && item === null && (
          <p className="rem-note">
            既定の項目は削除できません。お知らせが不要な場合はオフにしてください。
          </p>
        )}
      </div>

      <div className="savebar">
        <button className="btn primary" disabled={!canSave} onClick={() => void handleSave()}>
          保存する
        </button>
        {missingNote() !== null && <p className="note">{missingNote()}</p>}
      </div>

      <ConfirmDialog
        open={confirmDelete}
        title={`${item?.name ?? ''} のリマインダーを削除しますか?`}
        body="メンテナンス記録は削除されません(次回目安の計算に使われなくなります)。"
        confirmLabel="削除する"
        onConfirm={() => void handleDelete()}
        onCancel={() => setConfirmDelete(false)}
      />
      <ConfirmDialog
        open={confirmDiscard}
        title="入力を破棄しますか?"
        body="この画面で入力した内容は保存されません。"
        confirmLabel="破棄"
        onConfirm={close}
        onCancel={() => setConfirmDiscard(false)}
      />
    </section>
  )
}
