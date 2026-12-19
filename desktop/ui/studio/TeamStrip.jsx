import React from 'react';
import {Icon,projectName,stateName,useProviderName} from '../components.jsx';
import ModelIcon from './ModelIcon.jsx';
import {teamMembers} from './studio-view.mjs';

export default React.memo(function TeamStrip({roles,overrides,thread,project,active,background,onThread,catalogs,onModels,onInspect,onRoles}) {
  const providerName=useProviderName();
  const run=active || thread?.runs?.at(-1);
  const people=teamMembers(roles,overrides,run);
  const visible=people.slice(0,3);
  const running=people.filter(person=>person.running);
  const activity=running.map(person=>person.name).join('、');
  const title=thread?.title || background?.title || (project?projectName(project):'尚未选择项目');
  const caption=background?projectName(project)+' · '+stateName(background.latestRunState):
    run?[activity,stateName(run.state)].filter(Boolean).join(' · '):
    (project?'项目团队':'全局职位')+' · '+roles.length+' 个职位';
  const open=background?()=>onThread(background.id):run?()=>onInspect(run.id,running[0]?.stepId):onModels || onRoles;
  return <section className="studio-team" aria-label={run?'本轮协作':'当前团队'}>
    <div className="studio-agents">
      {visible.map((person,index)=>{
        const {id,provider,stepId,name,running}=person;
        const model=person.model || (!stepId && catalogs.entries[provider]?.defaultModel) || '';
        const hint=[name,providerName(provider),model,stepId?stateName(person.state):'',stepId?'查看执行详情':'查看模型配置'].filter(Boolean).join(' · ');
        const prev=visible[index-1];
        const flow=running && prev?.state==='completed'?' forward':prev?.running && person.state==='completed'?' reverse':'';
        return <React.Fragment key={id}>
          {index>0 && <span aria-hidden="true" className={'studio-wire'+flow}/>}
          <button type="button" className={'studio-member'+(running?' live':'')} title={hint} aria-label={hint}
            onClick={stepId?()=>onInspect(run.id,stepId):onModels || onRoles}>
            <span className="studio-avatar"><ModelIcon provider={provider} model={model} size={23}/></span>
            <span>{name}</span>
          </button>
        </React.Fragment>;
      })}
    </div>
    <button className="studio-current" type="button" onClick={open} title={[title,caption].join(' · ')}>
      <i className={active || background?'live':''}/>
      <span><strong>{title}</strong><small>{caption}</small></span>
      {people.length>visible.length && !background?<small>+{people.length-visible.length}</small>:<Icon name="chevron" size={14}/>}
    </button>
  </section>;
});
