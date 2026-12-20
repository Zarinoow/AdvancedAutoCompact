-- Type text into the Terminal.app tab attached to the given tty, then press Enter.
-- Usage: osascript terminal-app-type.applescript </dev/ttysNNN> <text>
on run argv
	set targetTty to item 1 of argv
	set theText to item 2 of argv
	tell application "Terminal"
		repeat with aWindow in windows
			repeat with aTab in tabs of aWindow
				if (tty of aTab) is targetTty then
					do script theText in aTab
					return "sent"
				end if
			end repeat
		end repeat
	end tell
	error "Terminal.app tab not found: " & targetTty
end run
