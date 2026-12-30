import {
  Package,
  RefreshCw,
  SlidersHorizontal,
  WandSparkles,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "../../badge";
import { Button } from "../../button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../card";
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
  type SupplyHero,
  type SupplyRow,
} from "../contracts/supplies";
import { ApiError, createAccountRequest } from "../lib/api";
import {
  inventoryAttrFacets,
  matchesInventoryAttr,
} from "../lib/inventory-filter";
import { SupplyBatchDialog } from "./supply-batch-dialog";
import styles from "./supply-panel.module.css";

const QUALITY_LABEL: Record<string, string> = {
  GREEN: "绿",
  BLUE: "蓝",
  PURPLE: "紫",
  ORANGE: "橙",
  RED: "红",
};
const QUALITY_DOT: Record<string, string> = {
  GREEN: "bg-green-500",
  BLUE: "bg-blue-500",
  PURPLE: "bg-purple-500",
  ORANGE: "bg-orange-500",
  RED: "bg-red-500",
};
const QUALITY_ORDER = ["RED", "ORANGE", "PURPLE", "BLUE", "GREEN"];
const BOARD_SIZE = 6;
const BOARD_CELLS = BOARD_SIZE * BOARD_SIZE;
const SUPPLY_SORTS = [
  ["quality", "品质"],
  ["star", "星级"],
  ["cells", "格数"],
  ["name", "名称"],
] as const;
type SupplySort = (typeof SUPPLY_SORTS)[number][0];

const PIECE_TINTS = [
  {
    background: "rgba(59, 130, 246, .22)",
    borderColor: "rgba(37, 99, 235, .8)",
  },
  {
    background: "rgba(16, 185, 129, .22)",
    borderColor: "rgba(5, 150, 105, .8)",
  },
  {
    background: "rgba(245, 158, 11, .24)",
    borderColor: "rgba(217, 119, 6, .8)",
  },
  {
    background: "rgba(168, 85, 247, .22)",
    borderColor: "rgba(147, 51, 234, .8)",
  },
  {
    background: "rgba(236, 72, 153, .22)",
    borderColor: "rgba(219, 39, 119, .8)",
  },
  {
    background: "rgba(6, 182, 212, .22)",
    borderColor: "rgba(8, 145, 178, .8)",
  },
  {
    background: "rgba(234, 88, 12, .22)",
    borderColor: "rgba(194, 65, 12, .8)",
  },
  {
    background: "rgba(100, 116, 139, .24)",
    borderColor: "rgba(71, 85, 105, .8)",
  },
];

function qualityLabel(quality: string) {
  return QUALITY_LABEL[quality] ? `${QUALITY_LABEL[quality]}色` : quality;
}

function shapeKey(row: SupplyRow) {
  if (row.gridIcon) return row.gridIcon;
  if (row.cells.length)
    return row.cells
      .map(([x, y]) => `${x},${y}`)
      .sort()
      .join(";");
  return `shape:${row.shapeId}`;
}

function shapePattern(cells: SupplyRow["cells"]) {
  if (!cells.length) return "";
  const width = Math.max(...cells.map(([x]) => x)) + 1;
  const height = Math.max(...cells.map(([, y]) => y)) + 1;
  const filled = new Set(cells.map(([x, y]) => `${x},${y}`));
  return Array.from({ length: height }, (_, y) =>
    Array.from({ length: width }, (_, x) =>
      filled.has(`${x},${y}`) ? "■" : "·",
    ).join(""),
  ).join("/");
}

function Grade({ letter }: { letter: string }) {
  if (!letter) return null;
  return (
    <Badge variant="secondary" aria-label={`评级 ${letter}`}>
      {letter}
    </Badge>
  );
}

function ItemStars({ count }: { count: number }) {
  const label = `${count} 星`;
  if (count <= 0) return <span>{label}</span>;
  return (
    <span
      className="whitespace-nowrap text-(--warning)"
      role="img"
      aria-label={label}
      title={label}
    >
      {Number.isInteger(count) && count <= 5
        ? "★".repeat(count)
        : `★ × ${count}`}
    </span>
  );
}

function ShapeDiagram({
  row,
  large = false,
}: {
  row: SupplyRow;
  large?: boolean;
}) {
  if (!row.cells.length) return null;
  const width = Math.max(...row.cells.map(([x]) => x)) + 1;
  const height = Math.max(...row.cells.map(([, y]) => y)) + 1;
  const filled = new Set(row.cells.map(([x, y]) => `${x},${y}`));
  return (
    <span
      className={`${styles.shapeDiagram} ${large ? styles.shapeDiagramLarge : ""}`}
      style={{ gridTemplateColumns: `repeat(${width}, 1fr)` }}
      role="img"
      aria-label={`${row.shapeName || row.name} 造型，${row.gridNum} 格`}
    >
      {Array.from({ length: width * height }, (_, index) => {
        const x = index % width;
        const y = Math.floor(index / width);
        return (
          <span
            key={`${x},${y}`}
            className={
              filled.has(`${x},${y}`) ? styles.shapeCellOn : styles.shapeCellOff
            }
          />
        );
      })}
    </span>
  );
}

function SupplyShape({
  row,
  large = false,
}: {
  row: SupplyRow;
  large?: boolean;
}) {
  return (
    <span className={styles.shapeBox}>
      {row.icon ? (
        <img
          className={large ? styles.shapeIconLarge : styles.shapeIcon}
          alt=""
          src={row.icon}
          loading="lazy"
        />
      ) : (
        <Package
          className={large ? styles.shapeIconLarge : styles.shapeIcon}
          aria-hidden="true"
        />
      )}
      <ShapeDiagram row={row} large={large} />
    </span>
  );
}

function AttrList({ attrs }: { attrs: SupplyRow["attrs"] }) {
  if (!attrs.length)
    return <p className="text-sm text-muted-foreground">（无）</p>;
  return (
    <dl className="grid gap-1 text-sm">
      {attrs.map((attr) => (
        <div
          key={attr.name + attr.display}
          className="flex flex-wrap items-baseline justify-between gap-x-2"
        >
          <dt className="text-muted-foreground">{attr.name}</dt>
          <dd className="tabular-nums">
            {attr.display} <Grade letter={attr.letter} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function SupplyBoard({
  hero,
  rowsByUid,
}: {
  hero: SupplyHero;
  rowsByUid: Map<string, SupplyRow>;
}) {
  const tints = new Map<string, (typeof PIECE_TINTS)[number]>();
  for (const uid of hero.board) {
    if (uid && !tints.has(uid))
      tints.set(uid, PIECE_TINTS[tints.size % PIECE_TINTS.length]);
  }
  return (
    <div
      className={styles.board}
      role="img"
      aria-label={`${hero.name} 的 6×6 补给盘，已使用 ${hero.occupied} 格，空余 ${BOARD_CELLS - hero.occupied} 格`}
    >
      {hero.board.map((uid, index) => {
        if (!uid)
          return (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: 棋盘格子由固定坐标编号
              key={index}
              className={styles.emptyCell}
              aria-hidden="true"
            />
          );
        const row = rowsByUid.get(uid);
        const tint = tints.get(uid) ?? PIECE_TINTS[0];
        const anchor = row?.pos === index;
        return (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: 棋盘格子由固定坐标编号
            key={index}
            className={styles.filledCell}
            style={tint}
            title={
              row
                ? `${row.name} · ${qualityLabel(row.quality)} · ${row.star} 星`
                : undefined
            }
          >
            {anchor && row?.icon && (
              <img
                className={styles.cellIcon}
                alt=""
                src={row.icon}
                loading="lazy"
              />
            )}
          </span>
        );
      })}
    </div>
  );
}

function supplyBoardIndexes(cells: SupplyRow["cells"], pos: number) {
  if (!Number.isInteger(pos) || pos < 0 || pos >= BOARD_CELLS) return null;
  const left = pos % BOARD_SIZE;
  const top = Math.floor(pos / BOARD_SIZE);
  const indexes: number[] = [];
  for (const [x, y] of cells) {
    const column = left + x;
    const line = top + y;
    if (column < 0 || column >= BOARD_SIZE || line < 0 || line >= BOARD_SIZE)
      return null;
    indexes.push(line * BOARD_SIZE + column);
  }
  return indexes;
}

function PlacementBoard({
  hero,
  row,
  rowsByUid,
  selected,
  onSelect,
}: {
  hero: SupplyHero;
  row: SupplyRow;
  rowsByUid: Map<string, SupplyRow>;
  selected: number | null;
  onSelect: (index: number) => void;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const tints = new Map<string, (typeof PIECE_TINTS)[number]>();
  for (const uid of hero.board) {
    if (uid && !tints.has(uid))
      tints.set(uid, PIECE_TINTS[tints.size % PIECE_TINTS.length]);
  }
  const candidate = hover ?? selected;
  const indexes =
    candidate === null ? null : supplyBoardIndexes(row.cells, candidate);
  const fits = Boolean(indexes?.every((index) => hero.board[index] === null));
  const preview = new Set(indexes ?? []);
  return (
    <fieldset
      className={styles.board}
      aria-label={`为${hero.name}选择${row.name}的摆放位置`}
    >
      {hero.board.map((uid, index) => {
        const occupant = uid ? rowsByUid.get(uid) : undefined;
        const tint = uid ? tints.get(uid) : undefined;
        const anchor = occupant?.pos === index;
        const inPreview = preview.has(index);
        const classNames = [
          styles.boardCell,
          inPreview && fits ? styles.previewGood : "",
          inPreview && !fits ? styles.previewBad : "",
        ]
          .filter(Boolean)
          .join(" ");
        return (
          <button
            // biome-ignore lint/suspicious/noArrayIndexKey: 棋盘格子由固定坐标编号
            key={index}
            type="button"
            className={classNames}
            style={tint}
            aria-label={`第 ${Math.floor(index / BOARD_SIZE) + 1} 行第 ${(index % BOARD_SIZE) + 1} 列${occupant ? `，已有${occupant.name}` : "，空格"}`}
            aria-pressed={selected === index}
            onClick={() => onSelect(index)}
            onMouseEnter={() => setHover(index)}
            onMouseLeave={() => setHover(null)}
          >
            {anchor && occupant?.icon && (
              <img
                className={styles.cellIcon}
                alt=""
                src={occupant.icon}
                loading="lazy"
              />
            )}
          </button>
        );
      })}
    </fieldset>
  );
}

function SupplyPlaceDialog({
  row,
  heroes,
  rowsByUid,
  defaultHeroId,
  onConfirm,
  onClose,
}: {
  row: SupplyRow;
  heroes: SupplyHero[];
  rowsByUid: Map<string, SupplyRow>;
  defaultHeroId: string;
  onConfirm: (heroId: string, pos: number) => Promise<void>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [chosenHero, setChosenHero] = useState(
    defaultHeroId || heroes[0]?.heroId || "",
  );
  const [pos, setPos] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);
  const hero =
    heroes.find((item) => item.heroId === chosenHero) ?? heroes[0] ?? null;
  const changeHero = (id: string) => {
    setChosenHero(id);
    setPos(null);
    setError("");
  };
  const choose = (index: number) => {
    if (!hero) return;
    const indexes = supplyBoardIndexes(row.cells, index);
    if (!indexes) {
      setError("这个位置放不下：补给会超出棋盘");
      setPos(null);
      return;
    }
    if (indexes.some((cell) => hero.board[cell] !== null)) {
      setError("这个位置放不下：与已有补给重叠");
      setPos(null);
      return;
    }
    setError("");
    setPos(index);
  };
  const submit = async () => {
    if (!hero || pos === null) return;
    setBusy(true);
    setError("");
    try {
      await onConfirm(hero.heroId, pos);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "摆放失败");
    } finally {
      setBusy(false);
    }
  };
  const position =
    pos === null
      ? ""
      : `第 ${Math.floor(pos / BOARD_SIZE) + 1} 行第 ${(pos % BOARD_SIZE) + 1} 列`;
  return (
    <dialog
      ref={dialog}
      className={styles.placeDialog}
      aria-labelledby="supply-place-title"
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
      onClose={onClose}
    >
      <DialogHeader>
        <DialogTitle id="supply-place-title">摆放补给</DialogTitle>
        <DialogDescription>
          {[
            row.name,
            row.shapeName || row.templateName,
            `${row.gridNum} 格`,
            "造型固定，不能旋转",
          ]
            .filter(Boolean)
            .join(" · ")}
        </DialogDescription>
      </DialogHeader>
      {hero ? (
        <div className={styles.placeLayout}>
          <div className={styles.placePicker}>
            <label htmlFor="supply-place-hero" className="grid gap-1.5 text-sm">
              目标英雄
              <NativeSelect
                id="supply-place-hero"
                value={hero.heroId}
                disabled={busy}
                onChange={(event) => changeHero(event.target.value)}
              >
                {heroes.map((item) => (
                  <option key={item.heroId} value={item.heroId}>
                    {item.name}
                    {item.occupied > 0 ? `（已用 ${item.occupied} 格）` : ""}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <PlacementBoard
              hero={hero}
              row={row}
              rowsByUid={rowsByUid}
              selected={pos}
              onSelect={choose}
            />
            <p className="text-xs text-muted-foreground">
              点击棋盘格子作为造型左上角；高亮框表示该位置可以摆放。
            </p>
          </div>
          <div className={styles.placeInfo}>
            <SupplyShape row={row} large />
            <p className="font-medium">{row.name}</p>
            <p className="text-sm text-muted-foreground">
              {hero.name} · 已用 {hero.occupied} / {BOARD_CELLS} 格 · 空余{" "}
              {BOARD_CELLS - hero.occupied} 格
            </p>
            <p className="text-sm" role="status">
              {pos === null
                ? "请选择摆放位置。"
                : `已选择：${position}，占用 ${row.gridNum} 格。`}
            </p>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">没有可摆放的英雄。</p>
      )}
      <DialogFooter>
        <Button
          type="button"
          disabled={busy || !hero || pos === null}
          onClick={() => void submit()}
        >
          {busy ? "摆放中…" : "确认摆放"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={onClose}
        >
          取消
        </Button>
      </DialogFooter>
    </dialog>
  );
}

function SupplyActionDialog({
  title,
  description,
  detail,
  confirmLabel,
  onConfirm,
  onClose,
}: {
  title: string;
  description: string;
  detail: ReactNode;
  confirmLabel: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);
  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      await onConfirm();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "操作失败");
    } finally {
      setBusy(false);
    }
  };
  return (
    <dialog
      ref={dialog}
      aria-labelledby="supply-action-title"
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
      onClose={onClose}
    >
      <DialogHeader>
        <DialogTitle id="supply-action-title">{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <div className="text-sm">{detail}</div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button type="button" disabled={busy} onClick={() => void submit()}>
          {busy ? "处理中…" : confirmLabel}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={onClose}
        >
          取消
        </Button>
      </DialogFooter>
    </dialog>
  );
}

function SupplyDetailDialog({
  row,
  onClose,
}: {
  row: SupplyRow;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);
  const pos =
    row.pos !== null
      ? `第 ${Math.floor(row.pos / BOARD_SIZE) + 1} 行第 ${(row.pos % BOARD_SIZE) + 1} 列`
      : "";
  return (
    <dialog
      ref={dialog}
      aria-labelledby="supply-detail-title"
      onClose={onClose}
    >
      <DialogHeader>
        <DialogTitle id="supply-detail-title">{row.name}</DialogTitle>
        <DialogDescription>
          {[
            row.templateName,
            row.shapeName ? `造型 ${row.shapeName}` : "",
            `${row.gridNum} 格`,
            row.quality ? `${qualityLabel(row.quality)}${row.star} 星` : "",
          ]
            .filter(Boolean)
            .join(" · ")}
        </DialogDescription>
      </DialogHeader>
      <div className={styles.detailTop}>
        <SupplyShape row={row} large />
        <div className={styles.detailMeta}>
          <ItemStars count={row.star} />
          <p>
            {row.heroId
              ? `已装备 · ${row.heroName}${pos ? ` · ${pos}` : ""}`
              : "在仓库"}
          </p>
          {row.locked && <p className="text-muted-foreground">已锁定</p>}
          <p className="text-xs text-muted-foreground">
            造型固定，不能旋转；同造型可能有不同属性。
          </p>
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <h4 className="mb-2 font-medium">基础属性</h4>
          <AttrList attrs={row.baseAttrs} />
        </div>
        <div>
          <h4 className="mb-2 font-medium">额外属性</h4>
          <AttrList attrs={row.attrs} />
        </div>
      </div>
      <p className="break-all text-xs text-muted-foreground">
        UID {row.uid} · 补给 ID {row.supId} · 造型 ID {row.shapeId}
      </p>
      <DialogFooter>
        <form method="dialog">
          <Button type="submit" variant="outline">
            关闭
          </Button>
        </form>
      </DialogFooter>
    </dialog>
  );
}

function SupplyCard({
  row,
  onOpen,
  onPlace,
  onTakeOff,
}: {
  row: SupplyRow;
  onOpen: () => void;
  onPlace: () => void;
  onTakeOff: () => void;
}) {
  return (
    <Card className="relative gap-2 p-3 max-md:gap-2">
      <div className={styles.itemHead}>
        <SupplyShape row={row} />
        <div className={styles.itemIdentity}>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="link"
              aria-haspopup="dialog"
              className="h-auto min-w-0 shrink whitespace-normal break-all p-0 text-left after:absolute after:inset-0"
              onClick={onOpen}
            >
              {row.name}
            </Button>
            <Grade letter={row.ratingLetter} />
          </div>
          <div className={styles.itemMeta}>
            {row.quality && (
              <Badge variant="outline">
                <span
                  aria-hidden="true"
                  className={`size-1.5 rounded-full ${QUALITY_DOT[row.quality] ?? "bg-muted-foreground"}`}
                />
                {qualityLabel(row.quality)}
              </Badge>
            )}
            <ItemStars count={row.star} />
            <span>{row.gridNum} 格</span>
            {row.locked && <span>已锁定</span>}
            {row.heroId ? (
              <span>已装备 · {row.heroName}</span>
            ) : (
              <span>在仓库</span>
            )}
          </div>
        </div>
      </div>
      {row.baseAttrs.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {row.baseAttrs
            .map((attr) => `${attr.name} ${attr.display}`)
            .join(" · ")}
        </p>
      )}
      {row.attrs.length > 0 ? (
        row.attrs.map((attr) => (
          <div
            key={attr.name + attr.display}
            className="mt-auto flex items-baseline justify-between gap-2 text-xs"
          >
            <span className="text-muted-foreground">{attr.name}</span>
            <span className="font-medium tabular-nums">
              {attr.display} <Grade letter={attr.letter} />
            </span>
          </div>
        ))
      ) : (
        <p className="mt-auto text-xs text-muted-foreground">无额外属性</p>
      )}
      <div className={styles.cardActions}>
        {row.heroId ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="relative z-10"
            aria-label={`取下 ${row.name}`}
            onClick={onTakeOff}
          >
            取下
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="relative z-10"
            aria-label={`摆放 ${row.name}`}
            disabled={!row.cells.length}
            onClick={onPlace}
          >
            摆放
          </Button>
        )}
      </div>
    </Card>
  );
}

export function SupplyPanel({ account }: { account: string }) {
  const api = useMemo(() => createAccountRequest(account), [account]);
  const [rows, setRows] = useState<SupplyRow[]>([]);
  const [heroes, setHeroes] = useState<SupplyHero[]>([]);
  const [attrNotes, setAttrNotes] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [quality, setQuality] = useState("");
  const [size, setSize] = useState("");
  const [status, setStatus] = useState("");
  const [attr, setAttr] = useState("");
  const [sort, setSort] = useState<SupplySort>("quality");
  const [openFilters, setOpenFilters] = useState(false);
  const [shape, setShape] = useState("");
  const [heroId, setHeroId] = useState("");
  const [detail, setDetail] = useState("");
  const [notice, setNotice] = useState("");
  const [placeUid, setPlaceUid] = useState("");
  const [removeAction, setRemoveAction] = useState<
    { kind: "one"; uid: string } | { kind: "all"; heroId: string } | null
  >(null);
  const [batchOpen, setBatchOpen] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 账号变化由外层 key 重挂载，这里只跟随手动刷新
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setNotice("");
    void (async () => {
      try {
        const data = await api("/api/supplies", { signal: controller.signal });
        if (controller.signal.aborted) return;
        const parsed = parseSupplies(data);
        setRows(parsed.rows);
        setHeroes(parsed.heroes);
        setAttrNotes(parsed.attrNotes);
      } catch (caught) {
        if (controller.signal.aborted) return;
        setError(caught instanceof ApiError ? caught.message : "读取补给失败");
        setRows([]);
        setHeroes([]);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [api, reload]);

  const rowsByUid = useMemo(
    () => new Map(rows.map((row) => [row.uid, row])),
    [rows],
  );
  const sortedHeroes = useMemo(
    () =>
      [...heroes].sort(
        (a, b) =>
          b.occupied - a.occupied ||
          b.star - a.star ||
          a.name.localeCompare(b.name, "zh-CN"),
      ),
    [heroes],
  );
  const selectedHero =
    sortedHeroes.find((hero) => hero.heroId === heroId) ??
    sortedHeroes[0] ??
    null;
  const placedRows = useMemo(() => {
    if (!selectedHero) return [];
    return [
      ...new Set(
        selectedHero.board.filter((uid): uid is string => Boolean(uid)),
      ),
    ]
      .map((uid) => rowsByUid.get(uid))
      .filter((row): row is SupplyRow => Boolean(row));
  }, [selectedHero, rowsByUid]);

  const facets = useMemo(() => {
    const qualities = [
      ...new Set(rows.map((row) => row.quality).filter(Boolean)),
    ].sort((a, b) => QUALITY_ORDER.indexOf(a) - QUALITY_ORDER.indexOf(b));
    const sizes = [
      ...new Set(rows.map((row) => row.gridNum).filter((n) => n > 0)),
    ].sort((a, b) => b - a);
    const attrs = inventoryAttrFacets(rows);
    const shapes = new Map<
      string,
      { key: string; pattern: string; gridNum: number }
    >();
    for (const row of rows) {
      const key = shapeKey(row);
      if (!shapes.has(key))
        shapes.set(key, {
          key,
          pattern: shapePattern(row.cells),
          gridNum: row.gridNum,
        });
    }
    return {
      qualities,
      sizes,
      attrs,
      shapes: [...shapes.values()]
        .sort(
          (a, b) =>
            b.gridNum - a.gridNum ||
            a.pattern.localeCompare(b.pattern) ||
            a.key.localeCompare(b.key),
        )
        .map(({ key, pattern, gridNum }) => ({
          key,
          label: `${pattern || "未知形状"}（${gridNum}格）`,
        })),
    };
  }, [rows]);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = rows.filter((row) => {
      if (quality && row.quality !== quality) return false;
      if (size && String(row.gridNum) !== size) return false;
      if (shape && shapeKey(row) !== shape) return false;
      if (status === "idle" && row.heroId) return false;
      if (status === "equipped" && !row.heroId) return false;
      if (attr && !matchesInventoryAttr(row, attr)) return false;
      if (
        needle &&
        !(
          row.name +
          row.supId +
          row.shapeName +
          row.uid +
          row.heroName +
          [...row.attrs, ...row.baseAttrs].map((item) => item.name).join(" ")
        )
          .toLowerCase()
          .includes(needle)
      )
        return false;
      return true;
    });
    const compare: Record<string, (a: SupplyRow, b: SupplyRow) => number> = {
      quality: (a, b) =>
        b.qualityIndex - a.qualityIndex ||
        b.star - a.star ||
        b.gridNum - a.gridNum ||
        a.name.localeCompare(b.name, "zh-CN"),
      star: (a, b) =>
        b.star - a.star ||
        b.qualityIndex - a.qualityIndex ||
        b.gridNum - a.gridNum,
      cells: (a, b) =>
        b.gridNum - a.gridNum ||
        b.qualityIndex - a.qualityIndex ||
        b.star - a.star,
      name: (a, b) => a.name.localeCompare(b.name, "zh-CN"),
    };
    return [...filtered].sort(compare[sort]);
  }, [rows, query, quality, size, shape, status, attr, sort]);

  const idle = rows.filter((row) => !row.heroId).length;
  const filterCount = [quality, size, shape, status, attr].filter(
    Boolean,
  ).length;
  const filtered = filterCount > 0 || Boolean(query.trim());
  const clearFilters = () => {
    setQuality("");
    setSize("");
    setShape("");
    setStatus("");
    setAttr("");
  };
  const target = rows.find((row) => row.uid === detail) ?? null;
  const placing =
    rows.find(
      (row) => row.uid === placeUid && !row.heroId && row.cells.length > 0,
    ) ?? null;
  const removingOne =
    removeAction?.kind === "one"
      ? (rows.find((row) => row.uid === removeAction.uid) ?? null)
      : null;
  const removingHero =
    removeAction?.kind === "all"
      ? (heroes.find((hero) => hero.heroId === removeAction.heroId) ?? null)
      : null;

  const applyView = (data: unknown) => {
    const parsed = parseSupplies(data);
    setRows(parsed.rows);
    setHeroes(parsed.heroes);
    setAttrNotes(parsed.attrNotes);
    return parsed;
  };
  const confirmPlace = async (
    targetRow: SupplyRow,
    targetHeroId: string,
    pos: number,
  ) => {
    setNotice("");
    let parsed: ReturnType<typeof parseSupplies>;
    try {
      const data = await api("/api/supplies/place", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          uid: targetRow.uid,
          heroId: targetHeroId,
          pos,
          confirm: true,
        }),
      });
      parsed = applyView(data);
    } catch (caught) {
      throw new Error(
        caught instanceof Error && caught.message ? caught.message : "摆放失败",
      );
    }
    setHeroId(targetHeroId);
    setPlaceUid("");
    setDetail("");
    setNotice(
      `已摆放：${targetRow.name} → ${parsed.heroes.find((hero) => hero.heroId === targetHeroId)?.name ?? targetHeroId}`,
    );
  };
  const confirmRemove = async () => {
    setNotice("");
    if (removeAction?.kind === "one") {
      const row = rows.find((item) => item.uid === removeAction.uid);
      if (!row?.heroId) throw new Error("这件补给没有装备在英雄身上");
      try {
        const data = await api("/api/supplies/take-off", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            uid: row.uid,
            heroId: row.heroId,
            confirm: true,
          }),
        });
        applyView(data);
      } catch (caught) {
        throw new Error(
          caught instanceof Error && caught.message
            ? caught.message
            : "取下失败",
        );
      }
      setRemoveAction(null);
      setDetail("");
      setNotice(`已取下：${row.name}`);
      return;
    }
    if (removeAction?.kind === "all") {
      const hero = heroes.find((item) => item.heroId === removeAction.heroId);
      if (!hero) throw new Error("找不到要取下补给的英雄");
      if (hero.occupied === 0) throw new Error("这个英雄没有已摆放的补给");
      try {
        const data = await api("/api/supplies/take-off-all", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ heroId: hero.heroId, confirm: true }),
        });
        applyView(data);
      } catch (caught) {
        throw new Error(
          caught instanceof Error && caught.message
            ? caught.message
            : "全部取下失败",
        );
      }
      setRemoveAction(null);
      setDetail("");
      setNotice(`已取下 ${hero.name} 的全部补给`);
    }
  };

  return (
    <div className={styles.panel}>
      <Card className="gap-3 py-4">
        <CardHeader>
          <CardTitle role="heading" aria-level={2}>
            英雄补给盘
          </CardTitle>
          <CardDescription>
            每个英雄有 6×6 个补给格；补给造型由 3 或 4 格组成，不能旋转。
          </CardDescription>
          <CardAction>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <NativeSelect
                aria-label="选择英雄"
                value={selectedHero?.heroId ?? ""}
                disabled={!sortedHeroes.length}
                onChange={(event) => setHeroId(event.target.value)}
              >
                {sortedHeroes.map((hero) => (
                  <option key={hero.heroId} value={hero.heroId}>
                    {hero.name}
                    {hero.occupied > 0 ? `（已用 ${hero.occupied} 格）` : ""}
                  </option>
                ))}
              </NativeSelect>
              <Button
                type="button"
                size="sm"
                disabled={loading || !heroes.length}
                onClick={() => setBatchOpen(true)}
              >
                <WandSparkles aria-hidden="true" />
                一键补给
              </Button>
            </div>
          </CardAction>
        </CardHeader>
        <CardContent>
          {error ? (
            <p className="text-sm text-muted-foreground">
              补给盘读取失败，当前无法显示。
            </p>
          ) : loading && !heroes.length ? (
            <p className="text-sm text-muted-foreground">正在读取补给盘…</p>
          ) : selectedHero ? (
            <div className={styles.boardLayout}>
              <SupplyBoard hero={selectedHero} rowsByUid={rowsByUid} />
              <div className={styles.boardInfo}>
                <div className={styles.boardStats}>
                  <p className="text-sm">
                    {selectedHero.name} · 已使用{" "}
                    <strong className="tabular-nums">
                      {selectedHero.occupied}
                    </strong>{" "}
                    / {BOARD_CELLS} 格 · 空余{" "}
                    <strong className="tabular-nums">
                      {BOARD_CELLS - selectedHero.occupied}
                    </strong>{" "}
                    格
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={selectedHero.occupied === 0}
                    aria-label={`全部取下 ${selectedHero.name} 的补给`}
                    onClick={() =>
                      setRemoveAction({
                        kind: "all",
                        heroId: selectedHero.heroId,
                      })
                    }
                  >
                    全部取下
                  </Button>
                </div>
                {placedRows.length > 0 ? (
                  <ul
                    className={styles.placedList}
                    aria-label="该英雄已摆放的补给"
                  >
                    {placedRows.map((row) => (
                      <li key={row.uid}>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="justify-start gap-1.5"
                          onClick={() => setDetail(row.uid)}
                        >
                          {row.quality && (
                            <span
                              aria-hidden="true"
                              className={`size-1.5 rounded-full ${QUALITY_DOT[row.quality] ?? "bg-muted-foreground"}`}
                            />
                          )}
                          {row.name}
                          <span className="text-muted-foreground">
                            {row.gridNum} 格
                          </span>
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    这个英雄还没有摆放补给。
                  </p>
                )}
                {placedRows.length > 0 && (
                  <AttrList attrs={placedRows.flatMap((row) => row.attrs)} />
                )}
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">没有可查看的英雄。</p>
          )}
        </CardContent>
      </Card>

      <Card className="gap-3 py-4">
        <CardHeader>
          <CardTitle role="heading" aria-level={2}>
            补给仓库
          </CardTitle>
          <CardDescription role="status">
            {error ||
              (loading
                ? "正在读取补给…"
                : filtered
                  ? `显示 ${shown.length} 件，共 ${rows.length} 件补给`
                  : `共 ${rows.length} 件补给 · 仓库 ${idle} 件 · 已装备 ${rows.length - idle} 件`)}
          </CardDescription>
          <CardAction>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={loading}
              onClick={() => setReload((n) => n + 1)}
            >
              <RefreshCw size={15} aria-hidden="true" />
              刷新
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className={styles.content}>
          <div className={styles.toolbar}>
            <Input
              className={styles.search}
              type="search"
              aria-label="搜索补给名称、造型、属性或英雄"
              placeholder="名称、造型或英雄"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <NativeSelect
              aria-label="补给排序"
              value={sort}
              onChange={(event) => setSort(event.target.value as SupplySort)}
            >
              {SUPPLY_SORTS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </NativeSelect>
            <Button
              type="button"
              variant={openFilters || filterCount ? "secondary" : "outline"}
              aria-expanded={openFilters}
              aria-controls="supply-filters"
              onClick={() => setOpenFilters(!openFilters)}
            >
              <SlidersHorizontal size={15} aria-hidden="true" />
              筛选
              {filterCount > 0 && (
                <Badge variant="outline">{filterCount}</Badge>
              )}
            </Button>
          </div>

          {notice && (
            <p role="status" className="text-sm text-(--success)">
              {notice}
            </p>
          )}

          {openFilters && (
            <div className="grid gap-3" id="supply-filters">
              <div className={styles.facets}>
                <label htmlFor="supply-quality">
                  品质
                  <NativeSelect
                    id="supply-quality"
                    aria-label="补给品质"
                    value={quality}
                    onChange={(event) => setQuality(event.target.value)}
                  >
                    <option value="">全部</option>
                    {facets.qualities.map((value) => (
                      <option key={value} value={value}>
                        {QUALITY_LABEL[value] ?? value}
                      </option>
                    ))}
                  </NativeSelect>
                </label>
                <label htmlFor="supply-size">
                  格数
                  <NativeSelect
                    id="supply-size"
                    aria-label="补给格数"
                    value={size}
                    onChange={(event) => setSize(event.target.value)}
                  >
                    <option value="">全部</option>
                    {facets.sizes.map((value) => (
                      <option key={value} value={String(value)}>
                        {value} 格
                      </option>
                    ))}
                  </NativeSelect>
                </label>
                <label htmlFor="supply-shape">
                  形状
                  <NativeSelect
                    id="supply-shape"
                    aria-label="补给形状"
                    value={shape}
                    onChange={(event) => setShape(event.target.value)}
                  >
                    <option value="">全部</option>
                    {facets.shapes.map((option) => (
                      <option key={option.key} value={option.key}>
                        {option.label}
                      </option>
                    ))}
                  </NativeSelect>
                </label>
                <label htmlFor="supply-status">
                  状态
                  <NativeSelect
                    id="supply-status"
                    aria-label="补给状态"
                    value={status}
                    onChange={(event) => setStatus(event.target.value)}
                  >
                    <option value="">全部</option>
                    <option value="idle">在仓库</option>
                    <option value="equipped">已装备</option>
                  </NativeSelect>
                </label>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={!filterCount}
                  onClick={clearFilters}
                >
                  清空筛选
                </Button>
              </div>
              <div className={styles.attrOptions}>
                <Button
                  type="button"
                  size="sm"
                  aria-pressed={attr === ""}
                  variant={attr === "" ? "default" : "outline"}
                  onClick={() => setAttr("")}
                >
                  全部属性
                </Button>
                {facets.attrs.map((name) => (
                  <Button
                    key={name}
                    type="button"
                    size="sm"
                    title={attrNotes[name]}
                    aria-pressed={attr === name}
                    variant={attr === name ? "default" : "outline"}
                    onClick={() => setAttr(attr === name ? "" : name)}
                  >
                    {name}
                  </Button>
                ))}
              </div>
            </div>
          )}

          <div className={styles.list} aria-busy={loading}>
            {shown.map((row) => (
              <SupplyCard
                key={row.uid}
                row={row}
                onOpen={() => setDetail(row.uid)}
                onPlace={() => {
                  setNotice("");
                  setPlaceUid(row.uid);
                }}
                onTakeOff={() => {
                  setNotice("");
                  setRemoveAction({ kind: "one", uid: row.uid });
                }}
              />
            ))}
            {!shown.length && !loading && !error && (
              <div className="col-span-full grid justify-items-center gap-2 py-5 text-sm text-muted-foreground">
                {rows.length
                  ? "没有符合条件的补给"
                  : "仓库和英雄补给盘里还没有补给"}
                {rows.length > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      clearFilters();
                      setQuery("");
                    }}
                  >
                    显示全部补给
                  </Button>
                )}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {target && (
        <SupplyDetailDialog
          key={target.uid}
          row={target}
          onClose={() => setDetail("")}
        />
      )}
      {placing && (
        <SupplyPlaceDialog
          key={placing.uid}
          row={placing}
          heroes={sortedHeroes}
          rowsByUid={rowsByUid}
          defaultHeroId={selectedHero?.heroId ?? ""}
          onConfirm={(heroId, pos) => confirmPlace(placing, heroId, pos)}
          onClose={() => setPlaceUid("")}
        />
      )}
      {removingOne && (
        <SupplyActionDialog
          key={`one:${removingOne.uid}`}
          title="取下补给"
          description={`${removingOne.name} · ${removingOne.heroName || "英雄补给"}`}
          detail="取下后补给会回到仓库，造型和属性不变。"
          confirmLabel="确认取下"
          onConfirm={confirmRemove}
          onClose={() => setRemoveAction(null)}
        />
      )}
      {removingHero && (
        <SupplyActionDialog
          key={`all:${removingHero.heroId}`}
          title="全部取下补给"
          description={`${removingHero.name} · 已用 ${removingHero.occupied} 格`}
          detail="将取下该英雄当前摆放的全部补给并放回仓库。"
          confirmLabel="全部取下"
          onConfirm={confirmRemove}
          onClose={() => setRemoveAction(null)}
        />
      )}
      {batchOpen && (
        <SupplyBatchDialog
          account={account}
          onClose={() => setBatchOpen(false)}
          onExecuted={(next) => {
            if (!next) return;
            setRows(next.rows);
            setHeroes(next.heroes);
            setAttrNotes(next.attrNotes);
          }}
        />
      )}
    </div>
  );
}
