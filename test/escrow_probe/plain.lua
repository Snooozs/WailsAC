-- Listed in escrow_ignore, so this file stays plain text. It is called from escrowed code and
-- reports every frame it can see, which shows what the escrowed frames below it look like.
EscrowProbePlain = {}

local function text(value)
    if value == nil then return 'nil' end
    return tostring(value)
end

function EscrowProbePlain.frames(label, side)
    local lines = {}
    for level = 1, 14 do
        local info = debug.getinfo(level, 'Slnu')
        if not info then break end
        lines[#lines + 1] = ('  L%d source=%q short_src=%q what=%s currentline=%s linedefined=%s name=%s'):format(
            level, text(info.source), text(info.short_src), text(info.what), text(info.currentline),
            text(info.linedefined), text(info.name))
    end
    print(('[escrow-probe:%s] plain-stack %s\n%s'):format(side, label, table.concat(lines, '\n')))
end
