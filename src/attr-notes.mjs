// 属性说明来自官方属性总览 BattleAttrOverviewCfg.note。
// 官方客户端 getBattleAttrNote 会用单件属性数值填入 {0}/{1}；筛选按钮没有单件数值，
// 因此提示里改填同一换算公式，方便直接了解属性作用。
const rows = (config, table) => config?.tables?.[table]?.data ?? [];

// 与当前客户端 getBattleAttrNote 的数值换算一致。
const FORMULAS = {
  护甲: '（护甲÷(护甲+1000)×100%）',
  法抗: '（抗性÷(抗性+1000)×100%）',
  强攻: '（强攻÷(2×强攻+200)×100%，最高30%）',
  强能: '（强能÷(2×强能+200)×100%，最高30%）',
  'PVP增伤': '（属性数值÷100）%',
  低伤增加: '（属性数值÷80）%',
  'PVP减伤': '（属性数值÷(属性数值+10000)×100%）',
  高伤减少: '（属性数值÷(属性数值+8000)×100%）',
  攻击破除: '（属性数值÷(属性数值+9500)×100%）',
  法强破除: '（属性数值÷(属性数值+9500)×100%）',
  固伤增加: '属性数值',
  固伤减少: '属性数值',
  护甲增强: '（属性数值÷(属性数值+1800)×100%）',
  抗性增强: '（属性数值÷(属性数值+1800)×100%）',
  威仪: '（威慑÷(威慑+7500)×100%）',
  压制: '（压制÷(压制+5000)×100%）',
  控制抗性: '（控制抗性÷(控制抗性+750)×100%）',
};

export function attributeNotes(config) {
  const overview = rows(config, 'BattleAttrOverviewCfg');
  const notes = {};
  const byId = new Map();
  for (const row of overview) {
    if (typeof row?.id !== 'string' || typeof row?.name !== 'string' || typeof row?.note !== 'string') continue;
    if (!row.id || !row.name || !row.note.trim()) continue;
    byId.set(row.id, row);
    if (/^属性说明\s/.test(row.note)) continue;
    const formula = FORMULAS[row.id];
    const note = formula ? row.note.replace(/\{[01]\}/g, formula) : row.note;
    if (/\{\d+\}/.test(note)) continue;
    notes[row.name] = note;
  }
  // AdditionAttrOverviewCfg 的「额外生命」等名称共用对应基础属性的说明。
  for (const row of rows(config, 'AdditionAttrOverviewCfg')) {
    if (typeof row?.name !== 'string' || !row.name || notes[row.name]) continue;
    const base = byId.get(row.attrId);
    const note = base ? notes[base.name] : '';
    if (note) notes[row.name] = note;
  }
  return notes;
}
