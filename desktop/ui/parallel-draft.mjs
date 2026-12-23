const writable=roles=>roles.filter(role=>role.enabled!==false && role.access==='write');
const assignment=roleId=>({key:crypto.randomUUID(),roleId:roleId || '',goal:'',provider:'',model:'',effort:''});

export function newParallelDraft(roles,{trial=false}={}) {
  const writers=writable(roles);
  const assignments=[assignment(writers[0]?.id)];
  if(!trial) assignments.push(assignment((writers[1] || writers[0])?.id));
  return {title:'',assignments};
}
