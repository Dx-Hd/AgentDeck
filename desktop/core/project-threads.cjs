'use strict';

const {projectTeamKey}=require('./project-team.cjs');

// Read-only iteration. A validated header may exclude another project or
// answer a presence query. For evidence, load the checked body without
// admitting all previous conversations into the working set.
function* projectThreads(store,project,headerOnly=false) {
  const {threads}=store,key=projectTeamKey(project);
  for(const id of threads.keys()) {
    const header=threads.cold?.get(id);
    if(header && projectTeamKey(header.project)!==key) continue;
    const row=header && headerOnly?header:header && threads.read?threads.read(id):threads.get(id);
    if(row?.id===id && projectTeamKey(row.project)===key) yield row;
  }
}

module.exports={projectThreads};
