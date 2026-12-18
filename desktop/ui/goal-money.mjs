// Validate the original input before Number can round away excess digits.
export function readGoalBudget(input,total) {
  if(input==='') return null;
  const label=total===undefined?'费用上限':'单次费用上限';
  if(!/^(?:\d+(?:\.\d{0,8})?|\.\d{1,8})$/.test(input))
    throw new Error(label+'请用十进制数字，最多保留 8 位小数。');
  const amount=Number(input);
  if(total===undefined) {
    if(!(amount>0 && amount<=1000000)) throw new Error('费用上限须大于 0 且不超过 1000000，或留空。');
  } else if(total===null || amount>total) throw new Error('请填写总费用上限，单次费用上限不得超过总额。');
  return amount;
}

// Preserve the full reported value, including medians of two small amounts.
export function displayAmount(amount) {
  if(!Number.isFinite(amount) || amount<0) return '待核对';
  const [digits,places]=String(amount).split('e-');
  return places?'0.'+'0'.repeat(Number(places)-1)+digits.replace('.',''):digits;
}
