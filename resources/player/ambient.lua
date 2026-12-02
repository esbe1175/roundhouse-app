local mp = require 'mp'
local sample_id = 0
-- Called on the host's adaptive schedule, only while visible.
-- Readback remains inside MPV. Only the small color palette crosses IPC;
-- there is no screenshot encoder, disk write, second decoder, or frame loop.
mp.register_script_message('roundhouse-ambient-sample', function(columns_arg, rows_arg)
    local columns, rows = tonumber(columns_arg) or 6, tonumber(rows_arg) or 4
    if not ((columns == 6 and rows == 4) or (columns == 8 and rows == 6) or (columns == 10 and rows == 6)) then return end
    local started = mp.get_time()
    local frame = mp.command_native({ 'screenshot-raw', 'video', 'bgr0' })
    if not frame or not frame.data or frame.stride <= 0 then return end
    local colors = {}
    for row = 0, rows - 1 do
        for col = 0, columns - 1 do
            local r, g, b = 0, 0, 0
            for sy = 1, 3 do
                for sx = 1, 3 do
                    local x = math.min(frame.w - 1, math.floor((col + sx / 4) * frame.w / columns))
                    local y = math.min(frame.h - 1, math.floor((row + sy / 4) * frame.h / rows))
                    local offset = y * frame.stride + x * 4 + 1
                    local pb, pg, pr = frame.data:byte(offset, offset + 2)
                    r, g, b = r + pr, g + pg, b + pb
                end
            end
            colors[#colors + 1] = { math.floor(r / 9), math.floor(g / 9), math.floor(b / 9) }
        end
    end
    frame = nil
    collectgarbage('collect')
    sample_id = sample_id + 1
    mp.set_property_native('user-data/roundhouse/ambient', { colors = colors, columns = columns, rows = rows, sampleMs = (mp.get_time() - started) * 1000, sampleId = sample_id })
end)
