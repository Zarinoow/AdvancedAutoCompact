-- Type text into the iTerm2 session with the given unique id, then press Enter.
-- Usage: osascript iterm2-type.applescript <session-unique-id> <text>
on run argv
	set targetId to item 1 of argv
	set theText to item 2 of argv
	tell application "iTerm2"
		repeat with aWindow in windows
			repeat with aTab in tabs of aWindow
				repeat with aSession in sessions of aTab
					if (unique id of aSession) is targetId then
						tell aSession to write text theText
						return "sent"
					end if
				end repeat
			end repeat
		end repeat
	end tell
	error "iTerm2 session not found: " & targetId
end run
