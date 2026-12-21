import React, {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {Icon} from './components.jsx';

const MAX_SELECTED = 3;

export function SkillChips({skills = [], selectedIds = [], onRemove, testId = 'skill-chips'}) {
  if (!selectedIds.length) return null;
  const byId = new Map(skills.map(item => [item.id, item]));
  return <div className="skill-chips-bar" data-testid={testId} aria-label="已附加技能">
    {selectedIds.map(id => {
      const info = byId.get(id);
      const label = info?.name || id;
      return <button key={id} type="button" className="skill-chip"
        data-testid={`${testId}-${id}`}
        title={`移除技能「${label}」${info?.sourceLabel ? ' · ' + info.sourceLabel : ''}`}
        onClick={() => onRemove?.(id)}>
        <Icon name="sample" size={12}/>
        <span>{label}</span>
        <Icon name="close" size={11}/>
      </button>;
    })}
  </div>;
}

export default function SkillPicker({
  api,
  project = '',
  selectedIds = [],
  onChange,
  onSkillsLoaded,
  disabled = false,
  testId = 'skill-picker',
  onManageSkills,
}) {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState(null);
  const [state, setState] = useState({loaded: false, enabled: true, skills: [], error: ''});
  const wrapRef = useRef(null);
  const btnRef = useRef(null);
  const menuRef = useRef(null);

  const load = useCallback(async () => {
    if (!api?.skillsList) return;
    try {
      const data = await api.skillsList(project || '');
      const list = Array.isArray(data?.skills) ? data.skills : [];
      setState({loaded: true, enabled: data?.config?.enabled !== false, skills: list, error: ''});
      onSkillsLoaded?.(list);
    } catch (err) {
      setState(prev => ({...prev, loaded: true, error: String(err?.message || err).replace(/^.*?Error: /, '')}));
    }
  }, [api, project, onSkillsLoaded]);

  useEffect(() => {
    if (!open) return;
    void load();
  }, [open, load]);

  useEffect(() => {
    if (selectedIds.length && !state.loaded && api?.skillsList) {
      void load();
    }
  }, [selectedIds.length, state.loaded, api, load]);

  const updatePos = useCallback(() => {
    if (!btnRef.current) return;
    const rect = btnRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const topSafe = 74;
    const edge = 12;
    const gap = 7;
    const width = Math.min(340, Math.max(240, vw - edge * 2));
    const left = Math.max(edge, Math.min(rect.left, vw - width - edge));
    const spaceAbove = Math.max(0, rect.top - topSafe - gap);
    const spaceBelow = Math.max(0, vh - rect.bottom - edge - gap);
    if (spaceAbove >= 180 || spaceAbove >= spaceBelow) {
      setMenuPos({width, left, bottom: vh - rect.top + gap, maxHeight: Math.max(140, Math.min(320, spaceAbove))});
    } else {
      setMenuPos({width, left, top: Math.max(topSafe, rect.bottom + gap), maxHeight: Math.max(140, Math.min(320, spaceBelow))});
    }
  }, []);

  useLayoutEffect(() => {
    if (!open) { setMenuPos(null); return; }
    updatePos();
  }, [open, updatePos]);

  useEffect(() => {
    if (!open) return;
    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; updatePos(); });
    };
    const onDown = e => {
      if (wrapRef.current?.contains(e.target) || menuRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    const onKey = e => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        btnRef.current?.focus({preventScroll: true});
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
    };
  }, [open, updatePos]);

  if (!api?.skillsList) return null;

  const available = state.skills.filter(item => item.enabled !== false);
  const selectedSet = new Set(selectedIds);
  const atLimit = selectedIds.length >= MAX_SELECTED;

  function toggleSkill(id) {
    if (selectedSet.has(id)) {
      onChange?.(selectedIds.filter(item => item !== id));
    } else if (!atLimit) {
      onChange?.([...selectedIds, id]);
    }
  }

  return <div className="skill-picker-wrap" ref={wrapRef}>
    <button ref={btnRef} type="button"
      className={'skill-picker-btn' + (selectedIds.length ? ' is-active' : '')}
      data-testid={testId}
      disabled={disabled}
      aria-haspopup="menu"
      aria-expanded={open}
      title={selectedIds.length ? `已附加 ${selectedIds.length} 个技能（最多 ${MAX_SELECTED} 个）` : '附加 SKILL.md 技能规范'}
      onMouseDown={e => e.preventDefault()}
      onClick={() => setOpen(v => !v)}>
      <Icon name="sample" size={13}/>
      <span>{selectedIds.length ? `技能 · ${selectedIds.length}` : '技能'}</span>
    </button>
    {open && menuPos && createPortal(
      <div className="skill-picker-menu" ref={menuRef} style={menuPos}
        role="menu" aria-label="附加技能" data-testid={`${testId}-menu`}>
        <div className="skill-picker-head">
          <strong>附加技能（最多 {MAX_SELECTED} 个）</strong>
          <small>{selectedIds.length}/{MAX_SELECTED}</small>
        </div>
        <div className="skill-picker-body">
          {state.error ? <div className="skill-picker-empty">{state.error}</div>
            : !state.loaded ? <div className="skill-picker-empty">正在读取技能…</div>
            : !state.enabled ? <div className="skill-picker-empty">统一技能已关闭，请在设置中开启。</div>
            : !available.length ? <div className="skill-picker-empty">未发现可用 SKILL.md 技能，可在管理页新建或开启外部 CLI 来源。</div>
            : available.map(skill => {
              const checked = selectedSet.has(skill.id);
              const lockItem = !checked && atLimit;
              return <button key={skill.id} type="button" role="menuitemcheckbox"
                aria-checked={checked} disabled={lockItem}
                data-testid={`${testId}-item-${skill.id}`}
                className={'skill-picker-item' + (checked ? ' checked' : '')}
                onClick={() => toggleSkill(skill.id)}>
                <div className="skill-picker-item-main">
                  <div className="skill-picker-item-title">
                    <strong>{skill.name}</strong>
                    <span className="skill-source-badge">{skill.sourceLabel}</span>
                  </div>
                  {skill.description && <small>{skill.description}</small>}
                </div>
                <span className="skill-picker-check" aria-hidden="true">
                  {checked && <Icon name="check" size={13}/>}
                </span>
              </button>;
            })}
        </div>
        {onManageSkills && <div className="skill-picker-foot">
          <button type="button" data-testid={`${testId}-manage`}
            onClick={() => { setOpen(false); onManageSkills(); }}>
            <Icon name="settings" size={13}/>
            <span>管理技能…</span>
          </button>
        </div>}
      </div>,
      document.body
    )}
  </div>;
}
