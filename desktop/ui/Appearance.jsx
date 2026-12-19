import React, {useId} from 'react';
import {Icon} from './components.jsx';
import {Button} from './affectui/index.jsx';
import './appearance.css';

const defaults = {mode:'system', accent:'graphite', fontSize:'standard'};
const themes = [
  {id:'system', label:'跟随系统'},
  {id:'light', label:'浅色'},
  {id:'dark', label:'深色'},
];
const accents = [
  {id:'graphite', label:'石墨'},
  {id:'blue', label:'蓝色'},
  {id:'teal', label:'青绿'},
  {id:'violet', label:'紫色'},
];
const sizes = [
  {id:'small', label:'小', pixels:13},
  {id:'standard', label:'标准', pixels:15},
  {id:'large', label:'大', pixels:17},
];

function MiniWindow({tone}) {
  return <span className={'appearance-mini-window mini-'+tone}>
    <span className="appearance-mini-nav">
      <i/><i/><i/>
    </span>
    <span className="appearance-mini-conversation">
      <i className="mini-question"/>
      <span className="mini-answer"><i/><i/></span>
      <span className="mini-input"><i/></span>
    </span>
  </span>;
}

function ThemeChoice({choice, name, selected, onChange}) {
  return <label className="appearance-option appearance-theme-option">
    <input type="radio" name={name} value={choice.id} checked={selected} onChange={onChange}
      aria-label={choice.label} data-testid={'theme-'+choice.id}/>
    <span className="appearance-theme-face">
      <span className={'appearance-thumbnail thumbnail-'+choice.id} aria-hidden="true">
        {choice.id!=='dark' && <MiniWindow tone="light"/>}
        {choice.id!=='light' && <MiniWindow tone="dark"/>}
      </span>
      <span className="appearance-theme-caption">
        <span>{choice.label}</span>
        <span className="appearance-theme-check" aria-hidden="true">{selected && <Icon name="check" size={11}/>}</span>
      </span>
    </span>
  </label>;
}

export default function Appearance({appearance, onChange,closeBehavior='tray',onCloseBehavior,savingClose}) {
  const group = useId();
  const {mode = defaults.mode, accent = defaults.accent, fontSize = defaults.fontSize} = appearance || defaults;
  const accentLabel = accents.find(choice=>choice.id===accent)?.label;
  const isDefault = mode===defaults.mode && accent===defaults.accent && fontSize===defaults.fontSize;
  return <section className="appearance-page" aria-labelledby={group+'-title'} data-testid="appearance-page">
    <div className="appearance-content">
      <header className="appearance-header">
        <h2 id={group+'-title'}>外观</h2>
        <Button className="appearance-reset" size="sm" variant="secondary" onClick={()=>onChange({...defaults})}
          disabled={isDefault} data-testid="appearance-reset" icon={<Icon name="retry" size={14}/>}>恢复默认</Button>
      </header>
      <fieldset className="appearance-themes">
        <legend>界面主题</legend>
        <div className="appearance-theme-grid">
          {themes.map(choice=><ThemeChoice key={choice.id} choice={choice} name={group+'-theme'} selected={mode===choice.id}
            onChange={()=>onChange({mode:choice.id})}/>)}
        </div>
      </fieldset>
      <div className="appearance-row">
        <div className="appearance-row-text">
          <h3 id={group+'-accent'}>强调色</h3>
          <p>{accentLabel}</p>
        </div>
        <div role="radiogroup" aria-labelledby={group+'-accent'} className="appearance-swatches">
          {accents.map(choice=><label key={choice.id} className="appearance-option appearance-swatch" title={choice.label}>
            <input type="radio" name={group+'-accent'} value={choice.id} aria-label={choice.label}
              checked={accent===choice.id} onChange={()=>onChange({accent:choice.id})} data-testid={'accent-'+choice.id}/>
            <span className={'appearance-swatch-face swatch-'+choice.id} aria-hidden="true">
              {accent===choice.id && <Icon name="check" size={15}/>}
            </span>
          </label>)}
        </div>
      </div>
      <div className="appearance-row appearance-font-row">
        <div className="appearance-row-text">
          <h3 id={group+'-size'}>对话字号</h3>
          <p>用于消息正文和输入框</p>
        </div>
        <div role="radiogroup" aria-labelledby={group+'-size'} className="appearance-sizes">
          {sizes.map(choice=><label key={choice.id} className="appearance-option appearance-size">
            <input type="radio" name={group+'-size'} value={choice.id} aria-label={choice.label+'，'+choice.pixels+' 像素'}
              checked={fontSize===choice.id} onChange={()=>onChange({fontSize:choice.id})} data-testid={'font-'+choice.id}/>
            <span className="appearance-size-face">
              <span className="appearance-size-check" aria-hidden="true">{fontSize===choice.id && <Icon name="check" size={11}/>}</span>
              {choice.label}<small>{choice.pixels}</small>
            </span>
          </label>)}
        </div>
      </div>
      <figure className="appearance-type-preview">
        <figcaption>字号预览</figcaption>
        <p>先看一下 <code>README.md</code>，再继续这个任务。</p>
      </figure>
      {onCloseBehavior&&<div className="appearance-row close-preference">
        <div className="appearance-row-text">
          <h3 id={group+'-close'}>关闭窗口时</h3>
          <p>{closeBehavior==='tray'?'点击托盘雪花图标可恢复窗口，右键可退出工作台。':'空闲时退出，定时任务将暂停。有任务运行时仍会隐藏到托盘。'}</p>
        </div>
        <select aria-labelledby={group+'-close'} data-testid="close-behavior" value={closeBehavior}
          disabled={savingClose} onChange={event=>onCloseBehavior(event.target.value)}>
          <option value="tray">隐藏到系统托盘</option>
          <option value="quit">退出程序</option>
        </select>
      </div>}
    </div>
  </section>;
}
