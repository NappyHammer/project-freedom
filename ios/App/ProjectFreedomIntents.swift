import AppIntents
import EventKit
import Foundation

/// A Shortcuts/Siri action for creating one local iPhone reminder.
/// The action always asks for confirmation before it writes to Apple Reminders.
struct AddFreedomReminderIntent: AppIntent {
    static var title: LocalizedStringResource { "Add Project Freedom Reminder" }
    static var description = IntentDescription(
        "Create a reminder in the default iPhone Reminders list after confirmation."
    )

    @Parameter(title: "Reminder")
    var reminderTitle: String

    @Parameter(title: "Due date")
    var dueDate: Date

    static var parameterSummary: some ParameterSummary {
        Summary("Add reminder \(\.$reminderTitle) due \(\.$dueDate)")
    }

    func perform() async throws -> some IntentResult {
        let trimmedTitle = reminderTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedTitle.isEmpty, trimmedTitle.count <= 200 else {
            throw AddFreedomReminderError.invalidTitle
        }

        let store = EKEventStore()
        guard try await store.requestFullAccessToReminders() else {
            throw AddFreedomReminderError.permissionRequired
        }

        try await requestConfirmation()

        guard let remindersList = store.defaultCalendarForNewReminders() else {
            throw AddFreedomReminderError.noDefaultList
        }

        let reminder = EKReminder(eventStore: store)
        reminder.title = trimmedTitle
        reminder.calendar = remindersList
        reminder.dueDateComponents = Calendar.current.dateComponents(
            [.year, .month, .day, .hour, .minute],
            from: dueDate
        )
        try store.save(reminder, commit: true)

        return .result()
    }
}

private enum AddFreedomReminderError: LocalizedError {
    case invalidTitle
    case permissionRequired
    case noDefaultList

    var errorDescription: String? {
        switch self {
        case .invalidTitle:
            return "Enter a reminder title of 1 to 200 characters."
        case .permissionRequired:
            return "Grant Project Freedom full Reminders access in iPhone Settings before using this shortcut."
        case .noDefaultList:
            return "No default Reminders list is available on this iPhone."
        }
    }
}


/// A Siri/Shortcuts action for creating one local iPhone calendar event.
/// The action always asks for confirmation before it writes to Apple Calendar.
struct AddFreedomCalendarEventIntent: AppIntent {
    static var title: LocalizedStringResource { "Add Project Freedom Calendar Event" }
    static var description = IntentDescription(
        "Create a one-hour event in the default iPhone calendar after confirmation."
    )

    @Parameter(title: "Event")
    var eventTitle: String

    @Parameter(title: "Start date and time")
    var startDate: Date

    static var parameterSummary: some ParameterSummary {
        Summary("Add calendar event \(\.$eventTitle) at \(\.$startDate)")
    }

    func perform() async throws -> some IntentResult {
        let trimmedTitle = eventTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedTitle.isEmpty, trimmedTitle.count <= 200 else {
            throw AddFreedomCalendarEventError.invalidTitle
        }

        let store = EKEventStore()
        guard try await store.requestFullAccessToEvents() else {
            throw AddFreedomCalendarEventError.permissionRequired
        }

        try await requestConfirmation()

        guard let calendar = store.defaultCalendarForNewEvents else {
            throw AddFreedomCalendarEventError.noDefaultCalendar
        }

        let event = EKEvent(eventStore: store)
        event.title = trimmedTitle
        event.startDate = startDate
        event.endDate = startDate.addingTimeInterval(60 * 60)
        event.calendar = calendar
        try store.save(event, span: .thisEvent, commit: true)

        return .result()
    }
}

private enum AddFreedomCalendarEventError: LocalizedError {
    case invalidTitle
    case permissionRequired
    case noDefaultCalendar

    var errorDescription: String? {
        switch self {
        case .invalidTitle:
            return "Enter an event title of 1 to 200 characters."
        case .permissionRequired:
            return "Grant Project Freedom full Calendar access in iPhone Settings before using this shortcut."
        case .noDefaultCalendar:
            return "No default Calendar is available on this iPhone."
        }
    }
}

struct ProjectFreedomShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        [
            AppShortcut(
                intent: AddFreedomReminderIntent(),
                phrases: [
                    "Add a reminder with \(.applicationName)",
                    "Create a reminder with \(.applicationName)"
                ],
                shortTitle: "Add Reminder",
                systemImageName: "checklist"
            ),
            AppShortcut(
                intent: AddFreedomCalendarEventIntent(),
                phrases: [
                    "Add a calendar event with \(.applicationName)",
                    "Schedule an event with \(.applicationName)"
                ],
                shortTitle: "Add Event",
                systemImageName: "calendar.badge.plus"
            )
        ]
    }
}
