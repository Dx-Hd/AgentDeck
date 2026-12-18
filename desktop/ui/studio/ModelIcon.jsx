import React from 'react';
import {Icon} from '../components.jsx';
import {modelFamily} from './studio-view.mjs';

export default function ModelIcon({provider,model,size=18}) {
  const family=modelFamily(provider,model);
  return family
    ? <img className={'model-symbol '+family} src={'./studio/'+family+'.svg'} width={size} height={size} alt=""/>
    : <Icon name="terminal" size={size}/>;
}
