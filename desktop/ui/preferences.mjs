export function storageRead(key) { try {return localStorage.getItem(key);} catch {return null;} }
export function storageWrite(key,value) { try {localStorage.setItem(key,value);} catch {} }
