import React,{Component,createRef} from 'react';
import {testLogTruncation} from '../core/project-test-log.cjs';

const bottomThreshold=24;

function offsetTop(view,text,offset) {
  const range=document.createRange();
  range.setStart(text,offset);
  range.setEnd(text,offset+1);
  return range.getBoundingClientRect().top-view.getBoundingClientRect().top+view.scrollTop;
}

function tailOverlap(previous,next) {
  // Prefix table for finding the longest suffix of previous that starts the new tail.
  const lengths=new Uint32Array(next.length+1);
  for(let i=1;i<next.length;i++) {
    let length=lengths[i];
    while(length && next[i]!==next[length]) length=lengths[length];
    lengths[i+1]=length+Number(next[i]===next[length]);
  }
  let length=0;
  for(let i=0;i<previous.length;i++) {
    while(length && previous[i]!==next[length]) length=lengths[length];
    if(previous[i]===next[length]) length++;
  }
  return length;
}

function readingAnchor(view,previous,next) {
  const truncation=testLogTruncation(next);
  if(!truncation || next.startsWith(previous) || view.firstChild?.nodeType!==Node.TEXT_NODE) return null;
  const {headEnd,tailStart}=truncation;
  const text=view.firstChild;
  const previousTail=testLogTruncation(previous)?.tailStart;
  let low=0,high=previous.length-1;
  // Find the character on the first visible line in the old layout, including soft wraps.
  while(low<high) {
    const middle=Math.floor((low+high)/2);
    if(offsetTop(view,text,middle)<view.scrollTop) low=middle+1;
    else high=middle;
  }
  if(low<(previousTail ?? headEnd)) return null;

  // The new tail starts with a suffix of the previous output, followed by any new output.
  const start=previous.length-tailOverlap(previous.slice(previousTail ?? 0),next.slice(tailStart));
  if(low<start) return {offset:tailStart,inset:0};
  return {offset:tailStart+low-start,inset:offsetTop(view,text,low)-view.scrollTop};
}

export default class VerificationLog extends Component {
  state={following:true,buttonFocused:false};
  view=createRef();
  lastTop=0;

  componentDidMount() {
    if(this.props.active) this.scrollToLatest();
  }

  getSnapshotBeforeUpdate(previous) {
    if(previous.active && this.props.visible && !this.state.following && previous.log!==this.props.log) {
      return readingAnchor(this.view.current,previous.log,this.props.log);
    }
    return null;
  }

  componentDidUpdate(previous,_state,anchor) {
    const {active,log,visible}=this.props;
    if(active && !previous.active) {
      this.resume();
    } else if(active && this.state.following && log!==previous.log) {
      this.scrollToLatest();
    } else if(anchor && this.view.current.firstChild?.nodeType===Node.TEXT_NODE) {
      const view=this.view.current;
      view.scrollTop=offsetTop(view,view.firstChild,anchor.offset)-anchor.inset;
      this.lastTop=view.scrollTop;
    } else if(visible && log!==previous.log) {
      this.lastTop=this.view.current.scrollTop;
    }
  }

  scrollToLatest() {
    const view=this.view.current;
    view.scrollTop=view.scrollHeight;
    this.lastTop=view.scrollTop;
  }

  resume=()=>{
    if(!this.props.active) return;
    this.scrollToLatest();
    this.setState({following:true});
  };

  onScroll=event=>{
    if(!this.props.active) return;
    const view=event.currentTarget,top=view.scrollTop;
    if(top===this.lastTop) return;
    const following=top>this.lastTop && view.scrollHeight-view.clientHeight-top<=bottomThreshold;
    this.lastTop=top;
    if(following!==this.state.following) this.setState({following});
  };

  render() {
    const {active,id,log,origin}=this.props;
    const {following,buttonFocused}=this.state;
    return <>
      {(active || buttonFocused) && <div className="verify-log-actions">
        {active && <span data-testid={'verification-follow-state-'+id}>{following?'正在跟随':'已暂停跟随'}</span>}
        <button type="button" className="project-text-action" data-testid={'verification-latest-'+id}
          tabIndex={active?0:-1} aria-disabled={!active} onClick={this.resume}
          onFocus={()=>this.setState({buttonFocused:true})} onBlur={()=>this.setState({buttonFocused:false})}>回到最新</button>
      </div>}
      <pre className={'verify-log'+(active?' verify-log-live':'')} data-testid={'verification-log-'+id}
        tabIndex={0} aria-label="测试日志" ref={this.view} onScroll={this.onScroll}>{origin || log}</pre>
    </>;
  }
}
