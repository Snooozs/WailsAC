-- Local runner (plain Lua 5.4). Usage, normally through run.mjs:
--   lua run.lua <reps> <filter|-> <scale> <timeoutSeconds> label=path [label=path ...]
local dir = (arg[0]:gsub('[^/\\]*$', ''))
local core = dofile(dir .. 'core.lua')

local variants = {}
for i = 5, #arg do
    local label, path = arg[i]:match('^([^=]+)=(.+)$')
    assert(label, 'bad variant ' .. tostring(arg[i]))
    variants[#variants + 1] = { label = label, path = path }
end

local ok = core({
    reps = tonumber(arg[1]) or 5,
    filter = (arg[2] and arg[2] ~= '-') and arg[2] or nil,
    scale = tonumber(arg[3]) or 1,
    timeout = tonumber(arg[4]) or 60,
    variants = variants,
    load = function(path) return loadfile(path) end,
    size = function(path)
        local f = io.open(path, 'rb')
        if not f then return 0 end
        local size = f:seek('end')
        f:close()
        return size
    end,
    emit = print,
})
os.exit(ok and 0 or 2)
