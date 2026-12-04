const [n] = process.argv.slice(2);
if (!/^[0-9]$/.test(n ?? '')) { console.error('invalid digit'); process.exitCode = 1; }
else console.log(Number(n) * 2);
