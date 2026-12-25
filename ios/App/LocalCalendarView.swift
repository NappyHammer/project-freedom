import Combine
import EventKit
import SwiftUI
import UIKit

@MainActor
private final class LocalCalendarModel: ObservableObject {
    @Published private(set) var events: [EKEvent] = []
    @Published private(set) var reminders: [EKReminder] = []
    @Published private(set) var eventsAuthorized = false
    @Published private(set) var remindersAuthorized = false
    @Published private(set) var statusMessage: String?
    @Published private(set) var isWorking = false

    private let store = EKEventStore()

    func requestAccessAndRefresh() async {
        isWorking = true
        defer { isWorking = false }
        do {
            eventsAuthorized = try await store.requestFullAccessToEvents()
            remindersAuthorized = try await store.requestFullAccessToReminders()
            await refresh()
        } catch {
            statusMessage = "Calendar permission could not be requested: \(error.localizedDescription)"
        }
    }

    func refresh() async {
        let eventStatus = EKEventStore.authorizationStatus(for: .event)
        let reminderStatus = EKEventStore.authorizationStatus(for: .reminder)
        eventsAuthorized = eventStatus == .fullAccess
        remindersAuthorized = reminderStatus == .fullAccess

        let start = Calendar.current.startOfDay(for: .now)
        let end = Calendar.current.date(byAdding: .day, value: 30, to: start) ?? start
        if eventsAuthorized {
            let predicate = store.predicateForEvents(withStart: start, end: end, calendars: nil)
            events = store.events(matching: predicate).sorted { $0.startDate < $1.startDate }
        } else {
            events = []
        }

        if remindersAuthorized {
            reminders = await withCheckedContinuation { continuation in
                store.fetchReminders(matching: store.predicateForIncompleteReminders(
                    withDueDateStarting: nil,
                    ending: nil,
                    calendars: nil
                )) { items in
                    continuation.resume(returning: (items ?? []).sorted {
                        ($0.dueDateComponents?.date ?? .distantFuture) <
                        ($1.dueDateComponents?.date ?? .distantFuture)
                    })
                }
            }
        } else {
            reminders = []
        }
    }

    func addEvent(title: String, date: Date) throws {
        guard eventsAuthorized else { throw LocalCalendarError.permissionRequired }
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw LocalCalendarError.titleRequired }
        let event = EKEvent(eventStore: store)
        event.title = trimmed
        event.startDate = date
        event.endDate = date.addingTimeInterval(60 * 60)
        event.calendar = store.defaultCalendarForNewEvents
        try store.save(event, span: .thisEvent, commit: true)
        statusMessage = "Event added to your iPhone calendar."
        Task { await refresh() }
    }

    func addReminder(title: String, date: Date) throws {
        guard remindersAuthorized else { throw LocalCalendarError.permissionRequired }
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw LocalCalendarError.titleRequired }
        let reminder = EKReminder(eventStore: store)
        reminder.title = trimmed
        reminder.calendar = store.defaultCalendarForNewReminders()
        reminder.dueDateComponents = Calendar.current.dateComponents(
            [.year, .month, .day, .hour, .minute],
            from: date
        )
        try store.save(reminder, commit: true)
        statusMessage = "Reminder added to your iPhone Reminders."
        Task { await refresh() }
    }

    func completeReminder(_ reminder: EKReminder) throws {
        guard remindersAuthorized else { throw LocalCalendarError.permissionRequired }
        reminder.isCompleted = true
        try store.save(reminder, commit: true)
        statusMessage = "Reminder marked complete."
        Task { await refresh() }
    }
}

private enum LocalCalendarError: LocalizedError {
    case permissionRequired
    case titleRequired

    var errorDescription: String? {
        switch self {
        case .permissionRequired:
            return "Grant Project Freedom access to the relevant iPhone app first."
        case .titleRequired:
            return "Enter a title before saving."
        }
    }
}

struct LocalCalendarView: View {
    private enum SectionKind: String, CaseIterable, Identifiable {
        case events = "Calendar"
        case reminders = "Reminders"
        var id: String { rawValue }
    }

    @StateObject private var model = LocalCalendarModel()
    @State private var selectedSection: SectionKind = .events
    @State private var isShowingComposer = false
    @State private var title = ""
    @State private var date = Date.now.addingTimeInterval(60 * 60)
    @State private var errorMessage: String?

    var body: some View {
        NavigationStack {
            VStack(spacing: 12) {
                Picker("View", selection: $selectedSection) {
                    ForEach(SectionKind.allCases) { section in
                        Text(section.rawValue).tag(section)
                    }
                }
                .pickerStyle(.segmented)
                .padding(.horizontal)

                if !hasAccess {
                    ContentUnavailableView(
                        "Connect iPhone Calendar",
                        systemImage: "calendar.badge.clock",
                        description: Text("Project Freedom can read your upcoming events and reminders and add new ones after you grant permission. Your data stays in Apple's Calendar and Reminders apps.")
                    )
                    if selectedPermissionNeedsSettings {
                        Button("Open iPhone Settings", action: openAppSettings)
                            .buttonStyle(.borderedProminent)
                    } else {
                        Button("Grant Calendar & Reminders Access") {
                            Task { await model.requestAccessAndRefresh() }
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(model.isWorking)
                    }
                } else {
                    List {
                        if selectedSection == .events {
                            if model.events.isEmpty {
                                ContentUnavailableView("No upcoming events", systemImage: "calendar")
                            }
                            ForEach(model.events, id: \.eventIdentifier) { event in
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(event.title ?? "Untitled event").font(.headline)
                                    Text(event.startDate, style: .date)
                                        .font(.subheadline)
                                        .foregroundStyle(.secondary)
                                    Text(event.startDate, style: .time)
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                            }
                        } else {
                            if model.reminders.isEmpty {
                                ContentUnavailableView("No incomplete reminders", systemImage: "checklist")
                            }
                            ForEach(model.reminders, id: \.calendarItemIdentifier) { reminder in
                                HStack(alignment: .top) {
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(reminder.title).font(.headline)
                                        if let dueDate = reminder.dueDateComponents?.date {
                                            Text(dueDate, style: .date)
                                                .font(.caption)
                                                .foregroundStyle(.secondary)
                                        }
                                    }
                                    Spacer()
                                    Button("Complete") {
                                        do { try model.completeReminder(reminder) }
                                        catch { errorMessage = error.localizedDescription }
                                    }
                                    .buttonStyle(.bordered)
                                }
                            }
                        }
                    }
                    .listStyle(.insetGrouped)
                }

                if let statusMessage = model.statusMessage {
                    Text(statusMessage)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .padding(.horizontal)
                }
            }
            .navigationTitle("Calendar & Reminders")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        title = ""
                        date = Date.now.addingTimeInterval(60 * 60)
                        isShowingComposer = true
                    } label: {
                        Image(systemName: "plus")
                    }
                    .disabled(!hasAccess)
                    .accessibilityLabel("Add calendar item")
                }
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        Task { await model.refresh() }
                    } label: {
                        Image(systemName: "arrow.clockwise")
                    }
                    .accessibilityLabel("Refresh calendar")
                }
            }
            .sheet(isPresented: $isShowingComposer) {
                NavigationStack {
                    Form {
                        Section("New \(selectedSection == .events ? "event" : "reminder")") {
                            TextField("Title", text: $title)
                            DatePicker("Date and time", selection: $date)
                        }
                        Section {
                            Text(selectedSection == .events
                                 ? "The event will be added to your default iPhone calendar for one hour."
                                 : "The reminder will be added to your default iPhone Reminders list.")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .navigationTitle(selectedSection == .events ? "New Event" : "New Reminder")
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("Cancel") { isShowingComposer = false }
                        }
                        ToolbarItem(placement: .confirmationAction) {
                            Button("Save") { saveItem() }
                                .disabled(title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        }
                    }
                }
                .presentationDetents([.medium, .large])
            }
            .alert("Calendar & Reminders", isPresented: Binding(
                get: { errorMessage != nil },
                set: { if !$0 { errorMessage = nil } }
            )) {
                Button("OK", role: .cancel) { errorMessage = nil }
            } message: {
                Text(errorMessage ?? "")
            }
            .task { await model.refresh() }
        }
    }

    private var hasAccess: Bool {
        selectedSection == .events ? model.eventsAuthorized : model.remindersAuthorized
    }

    private var selectedPermissionNeedsSettings: Bool {
        let kind: EKEntityType = selectedSection == .events ? .event : .reminder
        let status = EKEventStore.authorizationStatus(for: kind)
        return status == .denied || status == .restricted
    }

    private func openAppSettings() {
        guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
        UIApplication.shared.open(url)
    }

    private func saveItem() {
        do {
            if selectedSection == .events {
                try model.addEvent(title: title, date: date)
            } else {
                try model.addReminder(title: title, date: date)
            }
            isShowingComposer = false
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
