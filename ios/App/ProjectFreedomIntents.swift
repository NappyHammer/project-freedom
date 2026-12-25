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

    @Parameter(title: "Due date", default: .now)
    var dueDate: Date

    static var parameterSummary: some ParameterSummary {
        Summary("Add reminder \\(.$reminderTitle)")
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

struct ProjectFreedomShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: AddFreedomReminderIntent(),
            phrases: [
                "Add a reminder with \\(.applicationName)",
                "Create a reminder with \\(.applicationName)"
            ],
            shortTitle: "Add Reminder",
            systemImageName: "checklist"
        )
    }
}
