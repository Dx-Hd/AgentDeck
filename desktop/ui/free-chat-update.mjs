export async function readChatUpdate(api,id,previous) {
  const last=previous?.id===id?previous.messages.at(-1):null;
  if(!last?.id || last.status!=='running') return api.chatRead(id);
  const response=await api.chatRead(id,last.id);
  if(Array.isArray(response?.messages)) return response;
  const {latest,count,...info}=response || {};
  if(info.id!==id || count!==previous.messages.length || latest?.id!==last.id || latest.status!=='running')
    return api.chatRead(id);
  // Providers may replace the entire answer. Never assume prefix-only updates.
  return {...info,messages:previous.messages.with(-1,latest)};
}
