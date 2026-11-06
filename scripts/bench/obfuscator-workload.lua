-- CPU-bound mixed workload for scripts/bench-shared-obfuscators.mjs: calls, closures, tables, strings, metatables.
local t0 = os.clock()
local function fib(n) if n < 2 then return n end return fib(n - 1) + fib(n - 2) end
local s = fib(25)
local t = {}
for i = 1, 150000 do t[i] = i * 2 end
local sum = 0
for _, v in ipairs(t) do sum = sum + v % 7 end
local parts = {}
for i = 1, 15000 do parts[#parts + 1] = tostring(i) .. ":" .. i % 13 end
local str = table.concat(parts, ",")
local c = 0
for _ in str:gmatch("%d+") do c = c + 1 end
local obj = setmetatable({ n = 0 }, { __index = { inc = function(self) self.n = self.n + 1 end } })
for _ = 1, 200000 do obj:inc() end
print(("work_ms %.1f"):format((os.clock() - t0) * 1000), s + sum + c + obj.n)
