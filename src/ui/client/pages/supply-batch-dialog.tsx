import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  GripVertical,
  Loader2,
  Plus,
  Search,
  Trash2,
  UserRound,
  WandSparkles,
  X,
} from "lucide-react";
import { type DragEvent, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../../button";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../dialog";
import { Input } from "../../input";
import { NativeSelect } from "../../native-select";
import {
  parseSupplies,
  parseSupplyBatchExecution,
  parseSupplyBatchPreview,
  type SupplyBatchHeroRule,
  type SupplyBatchRules,
  type SupplyHero,
  type SupplyView,
} from "../contracts/supplies";
import { createAccountRequest } from "../lib/api";
import styles from "./supply-batch-dialog.module.css";
import {
  addEligible,
  attributeCatalog,
  type BatchAssignments,
  batchChanges,
  defaultRulesForHero,
  formatActual,
  type HeroSummary,
  movePlacement,
  planAssignmentsToPayload,
  removePlacement,
  rowMap,
  summarizeHero,
  supplyBoardIndexes,
} from "./supply-batch-plan";

type Step = 1 | 2 | 3 | 4 | "report";

const STEP_LABELS = [
  [1, "选择英雄"],
  [2, "属性顺序"],
  [3, "补给范围"],
  [4, "调整并执行"],
] as const;

const TINTS = [
  ["rgba(59, 130, 246, .22)", "rgba(37, 99, 235, .8)"],
  ["rgba(16, 185, 129, .22)", "rgba(5, 150, 105, .8)"],
  ["rgba(245, 158, 11, .24)", "rgba(217, 119, 6, .8)"],
  ["rgba(168, 85, 247, .22)", "rgba(147, 51, 234, .8)"],
  ["rgba(236, 72, 153, .22)", "rgba(219, 39, 119, .8)"],
  ["rgba(6, 182, 212, .22)", "rgba(8, 145, 178, .8)"],
] as const;

const errorText = (caught: unknown, fallback: string) =>
  caught instanceof Error && caught.message ? caught.message : fallback;

function HeroAvatar({
  hero,
  size = "md",
}: {
  hero: SupplyHero | undefined;
  size?: "sm" | "md" | "lg";
}) {
  const className =
    size === "lg"
      ? styles.avatarLarge
      : size === "sm"
        ? styles.avatarSmall
        : styles.avatar;
  return hero?.avatar ? (
    <img className={className} src={hero.avatar} alt="" loading="lazy" />
  ) : (
    <span className={className} aria-hidden="true">
      <UserRound
        className={
          size === "lg" ? "size-6" : size === "sm" ? "size-3.5" : "size-5"
        }
      />
    </span>
  );
}

function reorderList<T>(items: T[], from: number, to: number): T[] {
  if (
    from === to ||
    from < 0 ||
    to < 0 ||
    from >= items.length ||
    to >= items.length
  )
    return items;
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

function ratioValue(raw: string): number {
  const number = Number(raw);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(10, Math.trunc(number)));
}

function tintFor(uid: string) {
  let hash = 0;
  for (const char of uid) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return TINTS[hash % TINTS.length];
}

function BatchBoard({
  hero,
  summary,
  rows,
  activeUid,
  validAnchors,
  onCell,
}: {
  hero: SupplyHero;
  summary: HeroSummary;
  rows: ReturnType<typeof rowMap>;
  activeUid: string;
  validAnchors: Set<number>;
  onCell: (index: number) => void;
}) {
  const anchors = summary.anchors;
  return (
    <fieldset
      className={styles.board}
      aria-label={`${hero.name} 的补给方案，已占 ${summary.filled} 格，空 ${summary.emptyCells} 格`}
    >
      {summary.board.map((uid, index) => {
        const row = uid ? rows.get(uid) : undefined;
        const tint = uid ? tintFor(uid) : null;
        const active = Boolean(uid && uid === activeUid);
        const overflow = summary.overflowCells.has(index);
        const classes = [
          styles.cell,
          uid ? styles.cellFilled : styles.cellEmpty,
          active ? styles.cellActive : "",
          overflow ? styles.cellOverflow : "",
          validAnchors.has(index) ? styles.cellTarget : "",
        ]
          .filter(Boolean)
          .join(" ");
        return (
          <button
            // biome-ignore lint/suspicious/noArrayIndexKey: 棋盘格子由固定坐标编号
            key={index}
            type="button"
            className={classes}
            style={
              tint ? { background: tint[0], borderColor: tint[1] } : undefined
            }
            aria-label={`第 ${Math.floor(index / 6) + 1} 行第 ${(index % 6) + 1} 列${row ? `，${row.name}${overflow ? "，超出占比" : ""}` : "，空位"}`}
            aria-pressed={active}
            onClick={() => onCell(index)}
          >
            {row && anchors.has(index) && (
              <img
                className={styles.cellIcon}
                src={row.icon}
                alt=""
                loading="lazy"
              />
            )}
            {overflow && <span className={styles.overflowDot} />}
          </button>
        );
      })}
    </fieldset>
  );
}

export function SupplyBatchDialog({
  account,
  onClose,
  onExecuted,
}: {
  account: string;
  onClose: () => void;
  onExecuted: (view?: SupplyView) => void;
}) {
  const api = useMemo(() => createAccountRequest(account), [account]);
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState<Step>(1);
  const [view, setView] = useState<SupplyView | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [ruleMap, setRuleMap] = useState<Record<string, SupplyBatchHeroRule>>(
    {},
  );
  const [scope, setScope] = useState<SupplyBatchRules["scope"]>("inventory");
  const [search, setSearch] = useState("");
  const [dragging, setDragging] = useState<{
    heroId: string;
    index: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [frozenRules, setFrozenRules] = useState<SupplyBatchRules | null>(null);
  const [snapshot, setSnapshot] = useState<SupplyView | null>(null);
  const [assignments, setAssignments] = useState<BatchAssignments>({});
  const [planIssues, setPlanIssues] = useState<string[]>([]);
  const [budgetExhausted, setBudgetExhausted] = useState(false);
  const [active, setActive] = useState<{
    heroId: string;
    uid: string;
  } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [partialConfirmed, setPartialConfirmed] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [report, setReport] = useState<ReturnType<
    typeof parseSupplyBatchExecution
  > | null>(null);

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 步骤变化时回到弹窗内容顶部
  useEffect(() => {
    body.current?.scrollTo({ top: 0 });
  }, [step]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload 只用于触发重新读取
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError("");
    void (async () => {
      try {
        const data = await api("/api/supplies", {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setView(parseSupplies(data));
      } catch (caught) {
        if (controller.signal.aborted) return;
        setLoadError(errorText(caught, "读取补给失败"));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [api, reload]);

  const sortedHeroes = useMemo(
    () =>
      view
        ? [...view.heroes].sort(
            (a, b) =>
              b.occupied - a.occupied ||
              b.star - a.star ||
              a.name.localeCompare(b.name, "zh-CN"),
          )
        : [],
    [view],
  );
  const visibleHeroes = sortedHeroes.filter(
    (hero) =>
      !search.trim() ||
      hero.name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const selectedHeroes = selected
    .map((id) => view?.heroes.find((hero) => hero.heroId === id))
    .filter((hero): hero is SupplyHero => Boolean(hero));

  const loadRule = (heroId: string) => {
    if (!view) return;
    setRuleMap((current) =>
      current[heroId]
        ? current
        : { ...current, [heroId]: defaultRulesForHero(view, heroId) },
    );
  };
  const toggleHero = (heroId: string) => {
    setMessage("");
    if (selected.includes(heroId)) {
      setSelected(selected.filter((id) => id !== heroId));
      setRuleMap((rules) => {
        const next = { ...rules };
        delete next[heroId];
        return next;
      });
    } else {
      loadRule(heroId);
      setSelected([...selected, heroId]);
    }
  };
  const moveHero = (index: number, direction: -1 | 1) => {
    setSelected((current) => reorderList(current, index, index + direction));
  };
  const moveAttribute = (heroId: string, index: number, to: number) => {
    setRuleMap((current) => {
      const rule = current[heroId];
      if (!rule) return current;
      return {
        ...current,
        [heroId]: {
          ...rule,
          attributes: reorderList(rule.attributes, index, to),
        },
      };
    });
  };
  const setRatio = (heroId: string, index: number, raw: string) => {
    setRuleMap((current) => {
      const rule = current[heroId];
      if (!rule) return current;
      return {
        ...current,
        [heroId]: {
          ...rule,
          attributes: rule.attributes.map((attr, at) =>
            at === index ? { ...attr, ratio: ratioValue(raw) } : attr,
          ),
        },
      };
    });
  };
  const dropAttribute = (
    event: DragEvent<HTMLLIElement>,
    heroId: string,
    to: number,
  ) => {
    event.preventDefault();
    if (dragging?.heroId === heroId) moveAttribute(heroId, dragging.index, to);
    setDragging(null);
  };

  const rulesPayload = (): SupplyBatchRules => ({
    scope,
    heroes: selected.map((heroId) => ({
      heroId,
      attributes: (ruleMap[heroId]?.attributes ?? []).map((attr) => ({
        name: attr.name,
        ratio: attr.ratio,
      })),
    })),
  });

  const generatePlan = async () => {
    if (!selected.length) {
      setError("请至少选择一个英雄");
      return;
    }
    const payload = rulesPayload();
    if (payload.heroes.some((hero) => !hero.attributes.length)) {
      setError("每个英雄都需要至少一个属性顺序");
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const data = await api("/api/supplies/batch/plan", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const parsed = parseSupplyBatchPreview(data);
      const nextAssignments: BatchAssignments = {};
      for (const hero of parsed.plan.heroes) {
        nextAssignments[hero.heroId] = hero.placements.map(({ uid, pos }) => ({
          uid,
          pos,
        }));
      }
      setSnapshot(parsed.snapshot);
      setFrozenRules({
        scope: parsed.plan.scope,
        heroes: parsed.plan.selected,
      });
      setAssignments(nextAssignments);
      setBudgetExhausted(parsed.plan.budgetExhausted);
      setPlanIssues(
        parsed.plan.issues
          .filter((issue) => issue.code !== "not-full")
          .map((issue) => {
            if (issue.code === "budget-exhausted")
              return "在本次计算预算内没有找到铺满方案，可以调整英雄或占比后重新生成，或确认后部分执行。";
            if (issue.code === "unconfigured-attribute")
              return `${issue.attribute} 没有配置优先级，只会在最后用于补空位。`;
            return `方案提示：${issue.code}`;
          }),
      );
      setActive(null);
      setConfirming(false);
      setPartialConfirmed(false);
      setStep(4);
    } catch (caught) {
      setError(errorText(caught, "生成方案失败"));
    } finally {
      setBusy(false);
    }
  };

  const invalidatePlan = () => {
    setSnapshot(null);
    setFrozenRules(null);
    setAssignments({});
    setActive(null);
    setConfirming(false);
    setError("");
    setMessage("");
  };

  const summaries = useMemo(() => {
    if (!snapshot || !frozenRules) return new Map<string, HeroSummary>();
    const result = new Map<string, HeroSummary>();
    for (const rule of frozenRules.heroes) {
      result.set(
        rule.heroId,
        summarizeHero(snapshot, rule, assignments[rule.heroId] ?? []),
      );
    }
    return result;
  }, [snapshot, frozenRules, assignments]);
  const changes = useMemo(
    () =>
      snapshot && frozenRules
        ? batchChanges(snapshot, frozenRules, assignments)
        : null,
    [snapshot, frozenRules, assignments],
  );
  const partial =
    summaries.size > 0 &&
    [...summaries.values()].some((summary) => summary.emptyCells > 0);

  const onCell = (heroId: string, index: number) => {
    if (!snapshot || !frozenRules) return;
    const heroAssignments = assignments[heroId] ?? [];
    const occupant = heroAssignments.find((placement) => {
      const row = rowMap(snapshot).get(placement.uid);
      return row
        ? (supplyBoardIndexes(row.cells, placement.pos) ?? []).includes(index)
        : false;
    });
    if (!active) {
      if (occupant) setActive({ heroId, uid: occupant.uid });
      return;
    }
    if (active.heroId !== heroId) {
      setActive(occupant ? { heroId, uid: occupant.uid } : null);
      return;
    }
    const result = movePlacement(
      snapshot,
      assignments,
      heroId,
      active.uid,
      index,
    );
    if (result.error) {
      setMessage(result.error);
      return;
    }
    setAssignments(result.assignments ?? assignments);
    setActive(null);
    setConfirming(false);
    setPartialConfirmed(false);
    setMessage("");
  };

  const activePlacement = active
    ? (assignments[active.heroId] ?? []).some(
        (placement) => placement.uid === active.uid,
      )
    : false;
  const validAnchors = useMemo(() => {
    if (!snapshot || !active) return new Set<number>();
    const result = new Set<number>();
    for (let pos = 0; pos < 36; pos++) {
      if (
        !movePlacement(snapshot, assignments, active.heroId, active.uid, pos)
          .error
      )
        result.add(pos);
    }
    return result;
  }, [snapshot, active, assignments]);

  const confirmExecution = async () => {
    if (!snapshot || !frozenRules) return;
    if (partial && !partialConfirmed) return;
    setExecuting(true);
    setError("");
    try {
      const data = await api("/api/supplies/batch/execute", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          confirm: true,
          allowPartial: partial,
          fingerprint: snapshot.fingerprint,
          rules: frozenRules,
          plan: planAssignmentsToPayload(frozenRules, assignments),
        }),
      });
      const result = parseSupplyBatchExecution(data);
      setReport(result);
      setConfirming(false);
      setStep("report");
      if (result.view) onExecuted(result.view);
    } catch (caught) {
      setConfirming(false);
      setError(errorText(caught, "执行一键补给失败"));
    } finally {
      setExecuting(false);
    }
  };

  const restart = () => {
    invalidatePlan();
    setReport(null);
    setSelected([]);
    setRuleMap({});
    setStep(1);
    setReload((value) => value + 1);
  };

  const canClose = !busy && !executing;
  const close = () => {
    if (canClose) onClose();
  };

  const progress = STEP_LABELS.map(([number, label]) => (
    <li
      key={number}
      className={
        step === number
          ? styles.stepActive
          : step !== "report" && step > number
            ? styles.stepDone
            : ""
      }
      aria-current={step === number ? "step" : undefined}
    >
      <span>{number}</span>
      {label}
    </li>
  ));

  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-labelledby="supply-batch-title"
      onCancel={(event) => {
        if (!canClose) event.preventDefault();
      }}
      onClose={close}
    >
      <DialogHeader>
        <div className={styles.titleRow}>
          <div>
            <DialogTitle
              id="supply-batch-title"
              className="flex items-center gap-2"
            >
              <WandSparkles className="size-4" aria-hidden="true" />
              一键补给
            </DialogTitle>
            <DialogDescription>
              按英雄和属性顺序虚拟分配现有补给，确认后再逐件调整真实补给盘。
            </DialogDescription>
          </div>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label="关闭一键补给"
            disabled={!canClose}
            onClick={close}
          >
            <X aria-hidden="true" />
          </Button>
        </div>
        {step !== "report" && (
          <ol className={styles.steps} aria-label="一键补给步骤">
            {progress}
          </ol>
        )}
      </DialogHeader>

      <div ref={body} className={styles.body}>
        {loading && !view ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            正在读取最新补给与英雄…
          </p>
        ) : loadError && !view ? (
          <div className="grid gap-2">
            <p className="text-sm text-(--destructive)">{loadError}</p>
            <div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setReload((value) => value + 1)}
              >
                重试
              </Button>
            </div>
          </div>
        ) : !view ? null : step === 1 ? (
          <div className={styles.heroPicker}>
            <section className={styles.pane} aria-label="可选英雄">
              <div className="flex items-center gap-2">
                <div className={styles.searchBox}>
                  <Search className="size-4" aria-hidden="true" />
                  <Input
                    aria-label="搜索英雄"
                    placeholder="搜索英雄"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </div>
                <span className="text-xs text-muted-foreground">
                  {visibleHeroes.length} 位
                </span>
              </div>
              <ul className={styles.heroList}>
                {visibleHeroes.map((hero) => {
                  const added = selected.includes(hero.heroId);
                  return (
                    <li key={hero.heroId}>
                      <Button
                        type="button"
                        variant="outline"
                        className="w-full justify-start gap-2"
                        disabled={added}
                        onClick={() => toggleHero(hero.heroId)}
                      >
                        <HeroAvatar hero={hero} size="sm" />
                        <span className="min-w-0 flex-1 truncate text-left">
                          {hero.name}
                        </span>
                        {hero.occupied > 0 && (
                          <span className="text-xs text-muted-foreground">
                            已用 {hero.occupied} 格
                          </span>
                        )}
                        <Plus className="size-4" aria-hidden="true" />
                      </Button>
                    </li>
                  );
                })}
                {!visibleHeroes.length && (
                  <li className="text-sm text-muted-foreground">
                    没有匹配的英雄
                  </li>
                )}
              </ul>
            </section>
            <section className={styles.pane} aria-label="已选英雄及顺序">
              <p className="text-sm text-muted-foreground">
                顺序决定同一属性补给由谁先用；最终写入顺序不影响方案结果。
              </p>
              {selectedHeroes.length ? (
                <ol className={styles.orderedList}>
                  {selectedHeroes.map((hero, index) => (
                    <li key={hero.heroId}>
                      <span className={styles.orderNumber}>{index + 1}</span>
                      <HeroAvatar hero={hero} size="sm" />
                      <span className="min-w-0 flex-1 truncate">
                        {hero.name}
                      </span>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        aria-label={`上移 ${hero.name}`}
                        disabled={index === 0}
                        onClick={() => moveHero(index, -1)}
                      >
                        <ArrowUp aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        aria-label={`下移 ${hero.name}`}
                        disabled={index === selected.length - 1}
                        onClick={() => moveHero(index, 1)}
                      >
                        <ArrowDown aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        aria-label={`移除 ${hero.name}`}
                        onClick={() => toggleHero(hero.heroId)}
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="text-sm text-muted-foreground">
                  还没有选择英雄。
                </p>
              )}
            </section>
          </div>
        ) : step === 2 ? (
          <div className={styles.attributePanels}>
            <p className="text-xs text-muted-foreground">
              一件补给同时命中多个属性时，只按该英雄排在最前的命中属性计算归属格数。属性名可悬停查看说明。
            </p>
            {selectedHeroes.map((hero) => {
              const rule = ruleMap[hero.heroId];
              if (!rule) return null;
              return (
                <section key={hero.heroId} className={styles.attributePanel}>
                  <header className={styles.panelHeader}>
                    <HeroAvatar hero={hero} />
                    <div>
                      <h3>{hero.name}</h3>
                      <p>
                        拖动把手或用箭头排序；占比 10 代表 100%，0
                        表示不预留、补位时仍按顺序使用。超出占比会标记，但不会阻止补满。
                      </p>
                    </div>
                  </header>
                  <ol className={styles.attributeList}>
                    {rule.attributes.map((attr, index) => {
                      const note =
                        view.attrNotes[attr.name] ||
                        attributeCatalog(view).find(
                          (entry) => entry.name === attr.name,
                        )?.note ||
                        "暂无官方属性说明";
                      return (
                        <li
                          key={`${hero.heroId}:${attr.name}`}
                          className={styles.attributeRow}
                          draggable
                          onDragStart={(event) => {
                            setDragging({ heroId: hero.heroId, index });
                            event.dataTransfer.effectAllowed = "move";
                          }}
                          onDragEnd={() => setDragging(null)}
                          onDragOver={(event) => event.preventDefault()}
                          onDrop={(event) =>
                            dropAttribute(event, hero.heroId, index)
                          }
                        >
                          <span
                            className={styles.dragHandle}
                            aria-hidden="true"
                            title="拖动排序"
                          >
                            <GripVertical />
                          </span>
                          <span className={styles.attributeName} title={note}>
                            {attr.name}
                          </span>
                          <div className={styles.ratioField}>
                            <span>占比</span>
                            <Input
                              type="number"
                              min={0}
                              max={10}
                              step={1}
                              inputMode="numeric"
                              aria-label={`${hero.name} ${attr.name} 占比`}
                              value={attr.ratio}
                              onChange={(event) =>
                                setRatio(hero.heroId, index, event.target.value)
                              }
                            />
                            <span>/10</span>
                          </div>
                          <div className={styles.rowActions}>
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              aria-label={`${hero.name} ${attr.name}上移`}
                              disabled={index === 0}
                              onClick={() =>
                                moveAttribute(hero.heroId, index, index - 1)
                              }
                            >
                              <ArrowUp aria-hidden="true" />
                            </Button>
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              aria-label={`${hero.name} ${attr.name}下移`}
                              disabled={index === rule.attributes.length - 1}
                              onClick={() =>
                                moveAttribute(hero.heroId, index, index + 1)
                              }
                            >
                              <ArrowDown aria-hidden="true" />
                            </Button>
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                </section>
              );
            })}
          </div>
        ) : step === 3 ? (
          <fieldset className={styles.scopePicker}>
            <legend>补给材料范围</legend>
            {(
              [
                [
                  "inventory",
                  "仅限库存",
                  "使用仓库补给和所选英雄身上的补给；可以重排所选英雄已有补给，不碰其他英雄。",
                  view.rows.filter(
                    (row) => !row.heroId || selected.includes(row.heroId),
                  ).length,
                ],
                [
                  "all",
                  "所有补给",
                  "还可拆用未选英雄身上的补给；被取走的位置留空，不替未选英雄补盘。",
                  view.rows.filter((row) => row.cells.length).length,
                ],
              ] as const
            ).map(([value, label, detail, count]) => (
              <label
                key={value}
                className={`${styles.scopeOption} ${scope === value ? styles.scopeSelected : ""}`}
              >
                <input
                  type="radio"
                  name="supply-batch-scope"
                  value={value}
                  checked={scope === value}
                  onChange={() => setScope(value)}
                />
                <span>
                  <strong>{label}</strong>
                  <small>{detail}</small>
                  <em>可用 {count} 件补给</em>
                </span>
              </label>
            ))}
            <p className="text-sm text-muted-foreground">
              生成时会重新读取账号；方案页里的空格、占比和缺料提示都以那份快照为准。
            </p>
          </fieldset>
        ) : step === 4 && snapshot && frozenRules ? (
          <div className={styles.planArea}>
            <div className={styles.planSummary}>
              <p className="text-sm">
                共 {summaries.size} 个英雄 · 已安排{" "}
                {[...summaries.values()].reduce(
                  (count, summary) => count + summary.filled,
                  0,
                )}{" "}
                / {summaries.size * 36} 格
                {partial ? " · 尚未铺满" : " · 已全部铺满"}
              </p>
              <p className="text-sm text-muted-foreground">
                预计 {changes?.removals.length ?? 0} 次取下、
                {changes?.additions.length ?? 0} 次摆放
                {changes?.donorHeroes.length
                  ? `；会涉及其他英雄：${changes.donorHeroes.map((hero) => hero.name).join("、")}`
                  : ""}
              </p>
              {planIssues.map((issue) => (
                <p key={issue} className={styles.warning}>
                  {issue}
                </p>
              ))}
              {budgetExhausted && (
                <p className={styles.warning}>
                  本次只保证给出已找到的部分，不代表剩余补给一定拼不满。
                </p>
              )}
            </div>
            {frozenRules.heroes.map((rule) => {
              const hero =
                snapshot.heroes.find((item) => item.heroId === rule.heroId) ??
                ({
                  heroId: rule.heroId,
                  name: rule.heroId,
                  avatar: "",
                  star: 0,
                  occupied: 0,
                  board: [],
                } as SupplyHero);
              const summary = summaries.get(rule.heroId);
              if (!summary) return null;
              const available = addEligible(
                snapshot,
                frozenRules,
                assignments,
                rule.heroId,
              );
              const activeHere = active?.heroId === rule.heroId ? active : null;
              return (
                <section key={rule.heroId} className={styles.planPanel}>
                  <div className={styles.planHero}>
                    <HeroAvatar hero={hero} size="lg" />
                    <h3>{hero.name}</h3>
                    <span
                      className={
                        summary.emptyCells
                          ? styles.partialPill
                          : styles.fullPill
                      }
                    >
                      {summary.emptyCells
                        ? `空 ${summary.emptyCells} 格`
                        : "36 / 36 已满"}
                    </span>
                  </div>
                  <div className={styles.planBoard}>
                    <BatchBoard
                      hero={hero}
                      summary={summary}
                      rows={rowMap(snapshot)}
                      activeUid={activeHere?.uid ?? ""}
                      validAnchors={
                        activeHere ? validAnchors : new Set<number>()
                      }
                      onCell={(index) => onCell(rule.heroId, index)}
                    />
                    <div className={styles.editTools}>
                      <NativeSelect
                        aria-label={`为${hero.name}添加补给`}
                        value={
                          activeHere && !activePlacement ? activeHere.uid : ""
                        }
                        onChange={(event) =>
                          setActive(
                            event.target.value
                              ? { heroId: rule.heroId, uid: event.target.value }
                              : null,
                          )
                        }
                      >
                        <option value="">添加补给…</option>
                        {available.map((row) => (
                          <option key={row.uid} value={row.uid}>
                            {row.name}
                            {row.attrs.length
                              ? ` · ${row.attrs.map((attr) => attr.name).join("/")}`
                              : " · 无额外属性"}
                            {row.heroId
                              ? ` · ${snapshot.heroes.find((item) => item.heroId === row.heroId)?.name ?? "其他英雄"}`
                              : " · 仓库"}
                          </option>
                        ))}
                      </NativeSelect>
                      {activeHere && activePlacement && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setAssignments((current) =>
                              removePlacement(
                                current,
                                rule.heroId,
                                activeHere.uid,
                              ),
                            );
                            setActive(null);
                            setConfirming(false);
                            setPartialConfirmed(false);
                            setMessage("");
                          }}
                        >
                          从方案移除
                        </Button>
                      )}
                      {activeHere && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setActive(null);
                            setMessage("");
                          }}
                        >
                          取消选择
                        </Button>
                      )}
                    </div>
                    {message && activeHere && (
                      <p className="text-xs text-(--destructive)" role="status">
                        {message}
                      </p>
                    )}
                    <p className="text-xs text-muted-foreground">
                      点击补给选中，再点击棋盘格作为定位点移动；带框的格子可放置。从方案移除后可再添加到其他英雄。
                    </p>
                  </div>
                  <div className={styles.planAttrs}>
                    <h4>属性与占比</h4>
                    <dl>
                      {summary.attributes.map((attr) => (
                        <div key={attr.name}>
                          <dt>{attr.name}</dt>
                          <dd>
                            归属 {attr.cells} 格
                            <span className="text-muted-foreground">
                              {" "}
                              / 上限 {attr.cap}
                            </span>
                            {attr.over > 0 && (
                              <span className={styles.overText}>
                                超 {attr.over} 格
                              </span>
                            )}
                            {attr.actual.map((actual) => (
                              <span
                                key={actual.name}
                                className="block text-xs text-muted-foreground"
                              >
                                实际 {formatActual(actual.type, actual.value)}
                              </span>
                            ))}
                          </dd>
                        </div>
                      ))}
                    </dl>
                    {summary.overflowCells.size > 0 && (
                      <p className={styles.warning}>
                        橙色标记的格子超出了对应属性的占比上限。
                      </p>
                    )}
                  </div>
                </section>
              );
            })}
            {confirming && changes && (
              <section
                className={styles.confirmPanel}
                aria-label="确认执行一键补给"
              >
                <h3>确认调整账号上的补给？</h3>
                <p>
                  将取下 {changes.removals.length} 件、摆放{" "}
                  {changes.additions.length} 件。
                  {changes.donorHeroes.length > 0 &&
                    ` 还会从 ${changes.donorHeroes.map((hero) => hero.name).join("、")} 取下被采用的补给。`}
                </p>
                {partial && (
                  <div className={styles.partialConfirm}>
                    <p>
                      所选英雄还有{" "}
                      {[...summaries.values()].reduce(
                        (count, summary) => count + summary.emptyCells,
                        0,
                      )}{" "}
                      格未铺满。
                    </p>
                    <label>
                      <input
                        type="checkbox"
                        checked={partialConfirmed}
                        onChange={(event) =>
                          setPartialConfirmed(event.target.checked)
                        }
                      />
                      我确认只执行当前能铺满的部分
                    </label>
                  </div>
                )}
                <p className="text-xs text-muted-foreground">
                  执行会逐件读取确认；如果中途失败或补给盘发生其他变化，会立即停止且不自动回滚。
                </p>
                <div className={styles.confirmActions}>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={executing}
                    onClick={() => setConfirming(false)}
                  >
                    返回调整
                  </Button>
                  <Button
                    type="button"
                    disabled={
                      executing ||
                      !changes.total ||
                      (partial && !partialConfirmed)
                    }
                    onClick={() => void confirmExecution()}
                  >
                    {executing && (
                      <Loader2
                        className="size-4 animate-spin"
                        aria-hidden="true"
                      />
                    )}
                    {executing ? "正在逐件执行…" : "确认执行"}
                  </Button>
                </div>
              </section>
            )}
          </div>
        ) : step === "report" && report ? (
          <div className={styles.report}>
            <h3>{report.ok ? "一键补给已完成" : "一键补给已停止"}</h3>
            <p>{report.message}</p>
            <p className="text-sm text-muted-foreground">
              已完成 {report.completed} / {report.total} 步。
              {!report.ok &&
                " 没有自动回滚已经确认的步骤，请按当前补给盘重新生成。"}
            </p>
            {report.steps.length > 0 && (
              <ol className={styles.reportSteps}>
                {report.steps.map((item) => (
                  <li key={`${item.index}:${item.kind}:${item.uid}`}>
                    <span
                      className={item.ok ? styles.stepSuccess : styles.stepFail}
                    >
                      {item.ok ? "已确认" : "未完成"}
                    </span>
                    <span>
                      {item.kind === "off" ? "取下" : "摆放"} {item.uid}
                      {item.pos === undefined
                        ? ""
                        : ` → 第 ${Math.floor(item.pos / 6) + 1} 行第 ${(item.pos % 6) + 1} 列`}
                    </span>
                    {item.error && (
                      <small className={styles.warning}>{item.error}</small>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </div>
        ) : null}

        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        {loading && view && (
          <p className="text-xs text-muted-foreground">正在刷新补给数据…</p>
        )}
      </div>

      <DialogFooter className={styles.footer}>
        {step === 1 && (
          <>
            <Button
              type="button"
              disabled={!selected.length}
              onClick={() => {
                for (const heroId of selected) loadRule(heroId);
                setError("");
                setStep(2);
              }}
            >
              下一步：属性顺序
            </Button>
            <Button type="button" variant="outline" onClick={close}>
              取消
            </Button>
          </>
        )}
        {step === 2 && (
          <>
            <Button
              type="button"
              disabled={selected.some(
                (heroId) => !(ruleMap[heroId]?.attributes.length ?? 0),
              )}
              onClick={() => {
                setError("");
                setStep(3);
              }}
            >
              下一步：补给范围
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setError("");
                setStep(1);
              }}
            >
              <ChevronLeft aria-hidden="true" />
              上一步
            </Button>
          </>
        )}
        {step === 3 && (
          <>
            <Button
              type="button"
              disabled={busy}
              onClick={() => void generatePlan()}
            >
              {busy && (
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              )}
              {busy ? "正在计算方案…" : "生成方案"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setError("");
                setStep(2);
              }}
            >
              <ChevronLeft aria-hidden="true" />
              上一步
            </Button>
          </>
        )}
        {step === 4 && (
          <>
            <Button
              type="button"
              disabled={
                executing || !changes?.total || !snapshot || !frozenRules
              }
              onClick={() => {
                setError("");
                setPartialConfirmed(false);
                setConfirming(true);
              }}
            >
              立即执行
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={executing || busy}
              onClick={() => void generatePlan()}
            >
              重新生成
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={executing}
              onClick={() => {
                invalidatePlan();
                setStep(3);
              }}
            >
              <ChevronLeft aria-hidden="true" />
              返回修改
            </Button>
          </>
        )}
        {step === "report" && (
          <>
            <Button type="button" onClick={onClose}>
              完成
            </Button>
            <Button type="button" variant="outline" onClick={restart}>
              重新开始
            </Button>
          </>
        )}
      </DialogFooter>
    </dialog>
  );
}
