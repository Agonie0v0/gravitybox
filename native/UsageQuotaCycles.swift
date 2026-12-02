import Cocoa

struct UsageQuotaCycleOption: Equatable {
    let id: String
    let window: String // "5h" | "weekly"
    let familyKey: String // "all" | "gemini" | "claude" | ...
    let familyTitle: String
    let menuTitle: String
    let buttonShortTitle: String
    let trendTitle: String
    let subtitle: String
    let metaText: String
    let rangeSummaryText: String
    let countdownText: String
    let startSec: Int?
    let endExclusiveSec: Int?
    let resetTimeIso: String?
    let isAvailable: Bool
    let targetAccountId: String?
}

enum UsageQuotaCycleCatalog {
    private static let fiveHourDurationSec = 5 * 3600
    private static let weeklyDurationSec = 7 * 86_400

    private static let dateTimeFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = Calendar(identifier: .gregorian)
        f.timeZone = .current
        f.dateFormat = "MM-dd HH:mm"
        return f
    }()

    private static let timeOnlyFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = Calendar(identifier: .gregorian)
        f.timeZone = .current
        f.dateFormat = "HH:mm"
        return f
    }()

    private static let monthDayFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = Calendar(identifier: .gregorian)
        f.timeZone = .current
        f.dateFormat = "MM-dd"
        return f
    }()

    private struct RawCandidate {
        let familyKey: String
        let familyDisplay: String
        let familyShort: String
        let windowKind: String // "5h" | "weekly"
        let percentage: Int?
        let known: Bool
        let stale: Bool
        let resetDate: Date?
        let resetTimeIso: String?
        let isOverdue: Bool
    }

    private static func normalizedFamilyNames(key: String, rawTitle: String) -> (key: String, display: String, short: String) {
        let lowKey = key.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let lowTitle = rawTitle.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if lowKey == "gemini" || (lowTitle.contains("gemini") && !lowTitle.contains("argon") && !lowTitle.contains("carbon")) {
            return ("gemini", "Gemini", "Gemini")
        }
        if lowKey == "claude" || lowTitle.contains("claude") || lowTitle.contains("gpt") {
            return ("claude", "Claude/GPT", "Claude")
        }
        let cleaned = rawTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        let label = cleaned.isEmpty ? key : cleaned
        let short = label.count > 10 ? String(label.prefix(10)) : label
        return (lowKey.isEmpty ? label.lowercased() : lowKey, label, short)
    }

    private static func extractCandidates(from contract: QuotaPresentation.Contract, now: Date) -> [RawCandidate] {
        var result: [RawCandidate] = []
        var seen = Set<String>()

        func appendCandidate(
            groupKey: String,
            groupTitle: String,
            windowKind: String,
            percentage: Int?,
            known: Bool,
            stale: Bool,
            resetDate: Date?,
            resetTimeIso: String?,
            isOverdue: Bool
        ) {
            let names = normalizedFamilyNames(key: groupKey, rawTitle: groupTitle)
            let dedupKey = "\(names.key)|\(windowKind)"
            guard !seen.contains(dedupKey) else { return }
            seen.insert(dedupKey)
            result.append(RawCandidate(
                familyKey: names.key,
                familyDisplay: names.display,
                familyShort: names.short,
                windowKind: windowKind,
                percentage: percentage,
                known: known,
                stale: stale,
                resetDate: resetDate,
                resetTimeIso: resetTimeIso,
                isOverdue: isOverdue
            ))
        }

        if !contract.displayGroups.isEmpty {
            for group in contract.displayGroups {
                for win in group.windows {
                    let normPeriod = win.period.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                    let kind: String?
                    if normPeriod == "5h" || normPeriod == "fivehour" || normPeriod == "five_hour" {
                        kind = "5h"
                    } else if normPeriod == "weekly" || normPeriod == "week" {
                        kind = "weekly"
                    } else {
                        kind = nil
                    }
                    guard let kind else { continue }
                    appendCandidate(
                        groupKey: group.key,
                        groupTitle: group.displayName,
                        windowKind: kind,
                        percentage: win.percentage,
                        known: win.known,
                        stale: win.effectiveStale(at: now),
                        resetDate: win.resetDate,
                        resetTimeIso: win.resetTime,
                        isOverdue: win.isResetOverdue(at: now)
                    )
                }
            }
        } else {
            let fallbackPairs: [(String, String, String, QuotaPresentation.Window?)] = [
                ("gemini", "Gemini", "5h", contract.gemini5h),
                ("claude", "Claude/GPT", "5h", contract.claude5h),
                ("gemini", "Gemini", "weekly", contract.geminiWeekly),
                ("claude", "Claude/GPT", "weekly", contract.claudeWeekly)
            ]
            for (gKey, gTitle, kind, win) in fallbackPairs {
                guard let win else { continue }
                appendCandidate(
                    groupKey: gKey,
                    groupTitle: gTitle,
                    windowKind: kind,
                    percentage: win.percentage,
                    known: win.known,
                    stale: win.stale || (win.resetDate.map { $0 <= now } ?? false),
                    resetDate: win.resetDate,
                    resetTimeIso: win.resetTime,
                    isOverdue: win.isResetOverdue(at: now)
                )
            }
        }

        return result
    }

    static func formatExactRange(startSec: Int, endExclusiveSec: Int) -> String {
        let start = Date(timeIntervalSince1970: TimeInterval(startSec))
        let end = Date(timeIntervalSince1970: TimeInterval(endExclusiveSec))
        return "\(dateTimeFormatter.string(from: start)) → \(dateTimeFormatter.string(from: end))"
    }

    static func buildOptions(
        contract: QuotaPresentation.Contract?,
        targetAccountId: String?,
        now: Date = Date()
    ) -> [UsageQuotaCycleOption] {
        guard let contract else {
            return [
                unavailableOption(window: "5h", expired: false, targetAccountId: targetAccountId),
                unavailableOption(window: "weekly", expired: false, targetAccountId: targetAccountId)
            ]
        }
        let candidates = extractCandidates(from: contract, now: now)
        var options: [UsageQuotaCycleOption] = []
        options.append(contentsOf: buildWindowOptions(window: "5h", durationSec: fiveHourDurationSec, candidates: candidates, targetAccountId: targetAccountId, now: now))
        options.append(contentsOf: buildWindowOptions(window: "weekly", durationSec: weeklyDurationSec, candidates: candidates, targetAccountId: targetAccountId, now: now))
        return options
    }

    private static func buildWindowOptions(
        window: String,
        durationSec: Int,
        candidates: [RawCandidate],
        targetAccountId: String?,
        now: Date
    ) -> [UsageQuotaCycleOption] {
        let matching = candidates.filter { $0.windowKind == window }
        let nowSec = now.timeIntervalSince1970

        var available: [(RawCandidate, Date, Int, Int)] = []
        var idle: [RawCandidate] = []
        var hasExpired = false

        for item in matching {
            if let resetDate = item.resetDate {
                let endSec = Int(round(resetDate.timeIntervalSince1970))
                let startSec = endSec - durationSec
                if resetDate > now && !item.isOverdue && Double(startSec) <= nowSec + 180 {
                    available.append((item, resetDate, startSec, endSec))
                } else {
                    hasExpired = true
                }
            } else if item.isOverdue {
                hasExpired = true
            } else if item.known && item.percentage == 100 {
                idle.append(item)
            }
        }

        if available.isEmpty {
            if !idle.isEmpty {
                let is5h = window == "5h"
                return [UsageQuotaCycleOption(
                    id: "idle:\(window)",
                    window: window,
                    familyKey: "all",
                    familyTitle: "",
                    menuTitle: L10n.t(is5h ? "usage.custom.cycle.5h_full" : "usage.custom.cycle.weekly_full"),
                    buttonShortTitle: L10n.t(is5h ? "usage.custom.cycle.5h" : "usage.custom.cycle.weekly"),
                    trendTitle: L10n.t(is5h ? "usage.custom.cycle.5h_full" : "usage.custom.cycle.weekly_full"),
                    subtitle: L10n.t("usage.custom.cycle.idle_hint"),
                    metaText: L10n.t("usage.custom.cycle.idle_badge"),
                    rangeSummaryText: "",
                    countdownText: "",
                    startSec: nil,
                    endExclusiveSec: nil,
                    resetTimeIso: nil,
                    isAvailable: false,
                    targetAccountId: targetAccountId
                )]
            }
            return [unavailableOption(window: window, expired: hasExpired, targetAccountId: targetAccountId)]
        }

        let minEnd = available.map(\.3).min() ?? 0
        let maxEnd = available.map(\.3).max() ?? 0
        let allSynchronized = (maxEnd - minEnd <= 60) && idle.isEmpty

        if allSynchronized, let first = available.first {
            let is5h = window == "5h"
            let startDate = Date(timeIntervalSince1970: TimeInterval(first.2))
            let endDate = Date(timeIntervalSince1970: TimeInterval(first.3))
            let countdown = QuotaPresentation.formatLocalCountdown(to: first.1, now: now)
            let meta = is5h
                ? "\(timeOnlyFormatter.string(from: startDate))–\(timeOnlyFormatter.string(from: endDate))"
                : "\(monthDayFormatter.string(from: startDate))–\(monthDayFormatter.string(from: endDate))"
            let lowestPct = available.compactMap(\.0.percentage).min()
            let subtitle = lowestPct.map {
                L10n.t("usage.custom.cycle.remaining_hint", ["pct": $0, "countdown": countdown])
            } ?? countdown
            return [UsageQuotaCycleOption(
                id: "merged:\(window)",
                window: window,
                familyKey: "all",
                familyTitle: "",
                menuTitle: L10n.t(is5h ? "usage.custom.cycle.5h_full" : "usage.custom.cycle.weekly_full"),
                buttonShortTitle: L10n.t(is5h ? "usage.custom.cycle.5h" : "usage.custom.cycle.weekly"),
                trendTitle: L10n.t(is5h ? "usage.custom.cycle.5h_full" : "usage.custom.cycle.weekly_full"),
                subtitle: subtitle,
                metaText: meta,
                rangeSummaryText: formatExactRange(startSec: first.2, endExclusiveSec: first.3),
                countdownText: countdown,
                startSec: first.2,
                endExclusiveSec: first.3,
                resetTimeIso: first.0.resetTimeIso,
                isAvailable: true,
                targetAccountId: targetAccountId
            )]
        }

        var rows: [UsageQuotaCycleOption] = []
        let is5h = window == "5h"
        for (item, resetDate, startSec, endSec) in available {
            let startDate = Date(timeIntervalSince1970: TimeInterval(startSec))
            let endDate = Date(timeIntervalSince1970: TimeInterval(endSec))
            let countdown = QuotaPresentation.formatLocalCountdown(to: resetDate, now: now)
            let meta = is5h
                ? "\(timeOnlyFormatter.string(from: startDate))–\(timeOnlyFormatter.string(from: endDate))"
                : "\(monthDayFormatter.string(from: startDate))–\(monthDayFormatter.string(from: endDate))"
            let subtitle = item.percentage.map {
                L10n.t("usage.custom.cycle.remaining_hint", ["pct": $0, "countdown": countdown])
            } ?? countdown
            let menuTitle = L10n.t(
                is5h ? "usage.custom.cycle.family_5h" : "usage.custom.cycle.family_weekly",
                ["family": item.familyDisplay]
            )
            let btnTitle = L10n.t(
                is5h ? "usage.custom.cycle.family_5h_short" : "usage.custom.cycle.family_weekly_short",
                ["family": item.familyShort]
            )
            let baseFull = L10n.t(is5h ? "usage.custom.cycle.5h_full" : "usage.custom.cycle.weekly_full")
            rows.append(UsageQuotaCycleOption(
                id: "\(item.familyKey):\(window)",
                window: window,
                familyKey: item.familyKey,
                familyTitle: item.familyDisplay,
                menuTitle: menuTitle,
                buttonShortTitle: btnTitle,
                trendTitle: "\(item.familyDisplay) · \(baseFull)",
                subtitle: subtitle,
                metaText: meta,
                rangeSummaryText: formatExactRange(startSec: startSec, endExclusiveSec: endSec),
                countdownText: countdown,
                startSec: startSec,
                endExclusiveSec: endSec,
                resetTimeIso: item.resetTimeIso,
                isAvailable: true,
                targetAccountId: targetAccountId
            ))
        }
        for item in idle {
            let menuTitle = L10n.t(
                is5h ? "usage.custom.cycle.family_5h" : "usage.custom.cycle.family_weekly",
                ["family": item.familyDisplay]
            )
            let btnTitle = L10n.t(
                is5h ? "usage.custom.cycle.family_5h_short" : "usage.custom.cycle.family_weekly_short",
                ["family": item.familyShort]
            )
            rows.append(UsageQuotaCycleOption(
                id: "idle:\(item.familyKey):\(window)",
                window: window,
                familyKey: item.familyKey,
                familyTitle: item.familyDisplay,
                menuTitle: menuTitle,
                buttonShortTitle: btnTitle,
                trendTitle: menuTitle,
                subtitle: L10n.t("usage.custom.cycle.idle_hint"),
                metaText: L10n.t("usage.custom.cycle.idle_badge"),
                rangeSummaryText: "",
                countdownText: "",
                startSec: nil,
                endExclusiveSec: nil,
                resetTimeIso: nil,
                isAvailable: false,
                targetAccountId: targetAccountId
            ))
        }
        return rows
    }

    private static func unavailableOption(window: String, expired: Bool, targetAccountId: String?) -> UsageQuotaCycleOption {
        let is5h = window == "5h"
        return UsageQuotaCycleOption(
            id: "\(expired ? "expired" : "unavailable"):\(window)",
            window: window,
            familyKey: "all",
            familyTitle: "",
            menuTitle: L10n.t(is5h ? "usage.custom.cycle.5h_full" : "usage.custom.cycle.weekly_full"),
            buttonShortTitle: L10n.t(is5h ? "usage.custom.cycle.5h" : "usage.custom.cycle.weekly"),
            trendTitle: L10n.t(is5h ? "usage.custom.cycle.5h_full" : "usage.custom.cycle.weekly_full"),
            subtitle: L10n.t(expired ? "usage.custom.cycle.expired_hint" : "usage.custom.cycle.unavailable_hint"),
            metaText: L10n.t(expired ? "usage.custom.cycle.expired_badge" : "usage.custom.cycle.unavailable_badge"),
            rangeSummaryText: "",
            countdownText: "",
            startSec: nil,
            endExclusiveSec: nil,
            resetTimeIso: nil,
            isAvailable: false,
            targetAccountId: targetAccountId
        )
    }
}

/// 紧凑的双行选项行，用于「自定义 ▾」弹出卡片左侧列表（官方配额周期 + 日历快捷范围）。
final class UsageCustomPopoverRow: NSControl {
    override var allowsVibrancy: Bool { false }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    private let titleLabel = text("", size: 12, weight: .medium, color: Design.primary, wrap: false)
    private let subtitleLabel = text("", size: 10, weight: .regular, color: Design.secondary, wrap: false)
    private let metaLabel = text("", size: 10.5, weight: .regular, color: Design.secondary, wrap: false)

    private let isSecondaryPreset: Bool
    var isSelectedOption: Bool = false { didSet { updateStyle() } }
    private var hovered: Bool = false { didSet { if oldValue != hovered { needsDisplay = true } } }
    private var trackingArea: NSTrackingArea?
    var onActivate: (() -> Void)?

    init(
        title: String,
        subtitle: String? = nil,
        meta: String? = nil,
        enabled: Bool = true,
        selected: Bool = false,
        secondaryPreset: Bool = false
    ) {
        self.isSecondaryPreset = secondaryPreset
        super.init(frame: .zero)
        self.isEnabled = enabled
        self.isSelectedOption = selected
        translatesAutoresizingMaskIntoConstraints = false

        titleLabel.stringValue = title
        titleLabel.lineBreakMode = .byTruncatingTail
        titleLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

        subtitleLabel.stringValue = subtitle ?? ""
        subtitleLabel.lineBreakMode = .byTruncatingTail
        subtitleLabel.isHidden = (subtitle ?? "").isEmpty
        subtitleLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

        metaLabel.stringValue = meta ?? ""
        metaLabel.font = .monospacedDigitSystemFont(ofSize: 10.5, weight: .regular)
        metaLabel.alignment = .right
        metaLabel.isHidden = (meta ?? "").isEmpty
        metaLabel.setContentHuggingPriority(.required, for: .horizontal)
        metaLabel.setContentCompressionResistancePriority(.required, for: .horizontal)

        let topSpacer = flexibleSpace()
        topSpacer.setContentCompressionResistancePriority(NSLayoutConstraint.Priority(1), for: .horizontal)
        let topRow = horizontal([titleLabel, topSpacer, metaLabel], spacing: 6)
        topRow.alignment = .centerY
        topRow.detachesHiddenViews = true

        let contentStack = vertical([topRow, subtitleLabel], spacing: 2)
        contentStack.alignment = .leading
        contentStack.detachesHiddenViews = true
        contentStack.translatesAutoresizingMaskIntoConstraints = false
        fillWidth(topRow, in: contentStack)
        fillWidth(subtitleLabel, in: contentStack)
        addSubview(contentStack)
        NSLayoutConstraint.activate([
            contentStack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 8),
            contentStack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -8),
            contentStack.topAnchor.constraint(equalTo: topAnchor, constant: (subtitle ?? "").isEmpty ? 6 : 5),
            contentStack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: (subtitle ?? "").isEmpty ? -6 : -5)
        ])

        setAccessibilityElement(true)
        setAccessibilityRole(.button)
        setAccessibilityLabel(title)
        updateStyle()
    }

    required init?(coder: NSCoder) { fatalError() }

    private func updateStyle() {
        let alpha: CGFloat = isEnabled ? 1.0 : 0.45
        alphaValue = alpha
        if isSelectedOption && isEnabled {
            titleLabel.font = .systemFont(ofSize: 12, weight: .semibold)
            titleLabel.textColor = Design.activeBlue
            subtitleLabel.textColor = Design.activeBlue.withAlphaComponent(0.90)
            metaLabel.textColor = Design.activeBlue.withAlphaComponent(0.92)
        } else {
            titleLabel.font = .systemFont(ofSize: 12, weight: isSecondaryPreset ? .regular : .medium)
            titleLabel.textColor = Design.primary
            subtitleLabel.textColor = Design.secondary
            metaLabel.textColor = isSecondaryPreset ? .tertiaryLabelColor : Design.secondary
        }
        needsDisplay = true
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let trackingArea { removeTrackingArea(trackingArea) }
        let area = NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self)
        trackingArea = area
        addTrackingArea(area)
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window == nil {
            hovered = false
        }
    }

    override func mouseEntered(with event: NSEvent) {
        guard isEnabled else { return }
        hovered = true
    }

    override func mouseExited(with event: NSEvent) {
        hovered = false
    }

    override func mouseUp(with event: NSEvent) {
        guard isEnabled else { return }
        let pt = convert(event.locationInWindow, from: nil)
        if bounds.contains(pt) {
            onActivate?()
        }
    }

    override func draw(_ dirtyRect: NSRect) {
        guard isEnabled && (isSelectedOption || hovered) else { return }
        let isDark = effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        let path = NSBezierPath(roundedRect: bounds, xRadius: 6, yRadius: 6)
        if isSelectedOption {
            Design.blue.withAlphaComponent(isDark ? 0.22 : 0.11).setFill()
        } else {
            (isDark ? NSColor.white.withAlphaComponent(0.07) : NSColor.black.withAlphaComponent(0.05)).setFill()
        }
        path.fill()
    }
}

/// 顶栏「自定义 ▾」触发按钮：紧邻 4 段控件，选中态高亮显示当前周期/预设短标签。
final class UsageCustomTriggerButton: NSButton {
    override var allowsVibrancy: Bool { false }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    var isActiveState: Bool = false {
        didSet {
            if oldValue != isActiveState {
                invalidateIntrinsicContentSize()
                needsDisplay = true
            }
        }
    }
    private var hovered: Bool = false { didSet { if oldValue != hovered { needsDisplay = true } } }
    private var trackingArea: NSTrackingArea?

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        commonInit()
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        commonInit()
    }

    private func commonInit() {
        bezelStyle = .rounded
        isBordered = false
        focusRingType = .none
        setButtonType(.momentaryChange)
        translatesAutoresizingMaskIntoConstraints = false
        setContentHuggingPriority(.required, for: .horizontal)
        setContentCompressionResistancePriority(.required, for: .horizontal)
        heightAnchor.constraint(equalToConstant: 28).isActive = true
    }

    override var intrinsicContentSize: NSSize {
        let font = NSFont.systemFont(ofSize: 12, weight: isActiveState ? .semibold : .medium)
        let titleW = ceil((title as NSString).size(withAttributes: [.font: font]).width)
        return NSSize(width: max(68, titleW + 28), height: 28)
    }

    override var title: String {
        didSet {
            invalidateIntrinsicContentSize()
            needsDisplay = true
        }
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let trackingArea { removeTrackingArea(trackingArea) }
        let area = NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self)
        trackingArea = area
        addTrackingArea(area)
    }

    override func mouseEntered(with event: NSEvent) { hovered = true }
    override func mouseExited(with event: NSEvent) { hovered = false }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window == nil {
            hovered = false
        }
    }

    override func draw(_ dirtyRect: NSRect) {
        let isDark = effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        let rect = bounds.insetBy(dx: 0.5, dy: 0.5)
        let path = NSBezierPath(roundedRect: rect, xRadius: 8, yRadius: 8)
        if isActiveState {
            Design.blue.withAlphaComponent(isDark ? 0.24 : 0.11).setFill()
            path.fill()
            Design.activeBlue.withAlphaComponent(isDark ? 0.50 : 0.30).setStroke()
            path.lineWidth = 0.8
            path.stroke()
        } else {
            let bg = hovered
                ? (isDark ? NSColor.white.withAlphaComponent(0.14) : NSColor.black.withAlphaComponent(0.055))
                : (isDark ? NSColor.white.withAlphaComponent(0.08) : NSColor.white.withAlphaComponent(0.96))
            bg.setFill()
            path.fill()
            (isDark ? NSColor.white.withAlphaComponent(0.14) : NSColor.black.withAlphaComponent(0.10)).setStroke()
            path.lineWidth = 0.65
            path.stroke()
        }

        let fg = isActiveState ? Design.activeBlue : Design.primary
        let font = NSFont.systemFont(ofSize: 12, weight: isActiveState ? .semibold : .medium)
        let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: fg]
        let textSize = (title as NSString).size(withAttributes: attrs)
        let chevronW: CGFloat = 8
        let gap: CGFloat = 4
        let totalW = textSize.width + gap + chevronW
        let startX = max(8, floor((bounds.width - totalW) / 2))
        let textRect = NSRect(x: startX, y: floor((bounds.height - textSize.height) / 2), width: textSize.width, height: textSize.height)
        (title as NSString).draw(in: textRect, withAttributes: attrs)

        let cx = textRect.maxX + gap + chevronW / 2
        let cy = bounds.midY
        let chevron = NSBezierPath()
        chevron.move(to: NSPoint(x: cx - 3.2, y: cy - 1.5))
        chevron.line(to: NSPoint(x: cx, y: cy + 1.7))
        chevron.line(to: NSPoint(x: cx + 3.2, y: cy - 1.5))
        chevron.lineWidth = 1.35
        chevron.lineCapStyle = .round
        chevron.lineJoinStyle = .round
        fg.withAlphaComponent(0.8).setStroke()
        chevron.stroke()
    }
}

/// 轻量级起止日期聚焦胶囊按钮，去重阴影并在聚焦端显示清晰的蓝色焦点边。
private final class UsageDatePillButton: NSButton {
    override var allowsVibrancy: Bool { false }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    var isFocusedEnd: Bool = false { didSet { if oldValue != isFocusedEnd { needsDisplay = true } } }
    var isDimmedByCycle: Bool = false { didSet { if oldValue != isDimmedByCycle { needsDisplay = true } } }
    private var hovered: Bool = false { didSet { if oldValue != hovered { needsDisplay = true } } }
    private var trackingArea: NSTrackingArea?

    init(target: AnyObject?, action: Selector) {
        super.init(frame: .zero)
        self.target = target
        self.action = action
        bezelStyle = .rounded
        isBordered = false
        focusRingType = .none
        translatesAutoresizingMaskIntoConstraints = false
        heightAnchor.constraint(equalToConstant: 26).isActive = true
    }

    required init?(coder: NSCoder) { fatalError() }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let trackingArea { removeTrackingArea(trackingArea) }
        let area = NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self)
        trackingArea = area
        addTrackingArea(area)
    }

    override func mouseEntered(with event: NSEvent) { hovered = true }
    override func mouseExited(with event: NSEvent) { hovered = false }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window == nil {
            hovered = false
        }
    }

    override func draw(_ dirtyRect: NSRect) {
        let isDark = effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        let rect = bounds.insetBy(dx: 0.75, dy: 0.75)
        let path = NSBezierPath(roundedRect: rect, xRadius: 7, yRadius: 7)

        if isFocusedEnd && !isDimmedByCycle {
            Design.blue.withAlphaComponent(isDark ? 0.16 : 0.06).setFill()
            path.fill()
            Design.activeBlue.withAlphaComponent(isDark ? 0.85 : 0.72).setStroke()
            path.lineWidth = 1.2
            path.stroke()
        } else {
            let bg = hovered
                ? (isDark ? NSColor.white.withAlphaComponent(0.09) : NSColor.black.withAlphaComponent(0.04))
                : (isDark ? NSColor.white.withAlphaComponent(0.045) : NSColor.black.withAlphaComponent(0.025))
            bg.setFill()
            path.fill()
            (isDark ? NSColor.white.withAlphaComponent(0.12) : NSColor.black.withAlphaComponent(0.10)).setStroke()
            path.lineWidth = 0.7
            path.stroke()
        }

        let fg: NSColor = isDimmedByCycle
            ? Design.secondary
            : (isFocusedEnd ? Design.activeBlue : Design.primary)
        let font = NSFont.monospacedDigitSystemFont(ofSize: 11.5, weight: (isFocusedEnd && !isDimmedByCycle) ? .semibold : .medium)
        let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: fg]
        let sz = (title as NSString).size(withAttributes: attrs)
        let textRect = NSRect(
            x: round((bounds.width - sz.width) / 2),
            y: round((bounds.height - sz.height) / 2),
            width: sz.width,
            height: sz.height
        )
        (title as NSString).draw(in: textRect, withAttributes: attrs)
    }
}

/// 单层双栏自定义时间范围弹出卡片（左侧官方配额周期 + 日历快捷，右侧起止日期 + 内嵌月历）。
final class UsageCustomRangePopoverController: NSViewController {
    private var calendar: Calendar = {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = .current
        return cal
    }()

    private var draftStartDate: String
    private var draftEndDate: String
    private var pickingStart: Bool = true
    private var displayedMonthStart: Date
    private var cycleOptions: [UsageQuotaCycleOption]
    private var activeCycleId: String?
    private var activeCalendarPreset: UsagePage.CustomDatePreset?

    private let leftStack = NSStackView()
    private let rightTitleLabel = text(L10n.t("usage.custom.section.date_range"), size: 12, weight: .semibold)
    private let dayBadge = pillBadge("", color: Design.blue)
    private let cycleInfoBox = DesignCardBox()
    private let cycleInfoTitleLabel = text("", size: 11.5, weight: .semibold, color: Design.primary, wrap: false)
    private let cycleInfoCountdownLabel = text("", size: 10, weight: .medium, color: Design.activeBlue, wrap: false)
    private let cycleInfoRangeLabel = text("", size: 10.5, weight: .regular, color: Design.secondary, wrap: false)
    private let startPillBtn = UsageDatePillButton(target: nil, action: #selector(focusStartPicker))
    private let endPillBtn = UsageDatePillButton(target: nil, action: #selector(focusEndPicker))
    private let errorLabel = text("", size: 10.5, weight: .medium, color: Design.warningText, wrap: true)
    private let monthTitleLabel = text("", size: 11.5, weight: .semibold)
    private let prevMonthBtn = DesignButton(title: "‹", target: nil, action: #selector(prevMonth))
    private let nextMonthBtn = DesignButton(title: "›", target: nil, action: #selector(nextMonth))
    private let todayShortcutBtn = DesignButton(title: L10n.t("usage.custom.today"), target: nil, action: #selector(pickToday))
    let gridView: DesignCalendarGridView
    private let hintLabel = text(L10n.t("usage.custom.calendar_hint"), size: 10.5, color: Design.secondary, wrap: false)
    private let applyButton = DesignButton(title: L10n.t("usage.custom.apply"), target: nil, action: #selector(applyDateRange))

    var onSelectCycle: ((UsageQuotaCycleOption) -> Void)?
    var onSelectPreset: ((UsagePage.CustomDatePreset) -> Void)?
    var onApplyDates: ((String, String) -> Void)?

    private static let monthFormatterZh: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_Hans_CN")
        f.calendar = Calendar(identifier: .gregorian)
        f.timeZone = .current
        f.dateFormat = "yyyy 年 M 月"
        return f
    }()

    private static let monthFormatterEn: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = Calendar(identifier: .gregorian)
        f.timeZone = .current
        f.dateFormat = "MMM yyyy"
        return f
    }()

    init(
        startDate: String,
        endDate: String,
        cycleOptions: [UsageQuotaCycleOption],
        activeCycleId: String?,
        activeCalendarPreset: UsagePage.CustomDatePreset?
    ) {
        self.draftStartDate = startDate
        self.draftEndDate = endDate
        self.cycleOptions = cycleOptions
        self.activeCycleId = activeCycleId
        self.activeCalendarPreset = activeCalendarPreset
        let anchor = UsagePage.parseIsoDay(endDate) ?? UsagePage.parseIsoDay(startDate) ?? Date()
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = .current
        cal.firstWeekday = L10n.shared.isEnglish ? 1 : 2
        self.calendar = cal
        let comps = cal.dateComponents([.year, .month], from: anchor)
        self.displayedMonthStart = cal.date(from: comps) ?? anchor
        self.gridView = DesignCalendarGridView(calendar: cal)
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func loadView() {
        let root = NSView(frame: NSRect(x: 0, y: 0, width: 534, height: 376))
        root.translatesAutoresizingMaskIntoConstraints = false

        // Left column: Official cycles + Calendar presets
        leftStack.orientation = .vertical
        leftStack.alignment = .leading
        leftStack.spacing = 2
        leftStack.translatesAutoresizingMaskIntoConstraints = false
        let leftPane = NSView()
        leftPane.translatesAutoresizingMaskIntoConstraints = false
        leftPane.addSubview(leftStack)
        NSLayoutConstraint.activate([
            leftPane.widthAnchor.constraint(equalToConstant: 244),
            leftStack.leadingAnchor.constraint(equalTo: leftPane.leadingAnchor, constant: 8),
            leftStack.trailingAnchor.constraint(equalTo: leftPane.trailingAnchor, constant: -8),
            leftStack.topAnchor.constraint(equalTo: leftPane.topAnchor, constant: 10),
            leftStack.bottomAnchor.constraint(lessThanOrEqualTo: leftPane.bottomAnchor, constant: -10)
        ])

        let vDivider = NSBox()
        vDivider.boxType = .custom
        vDivider.borderWidth = 0
        vDivider.fillColor = Design.border
        vDivider.translatesAutoresizingMaskIntoConstraints = false
        vDivider.widthAnchor.constraint(equalToConstant: 0.75).isActive = true

        // Right column: Date pickers + Embedded Calendar Grid + Apply
        dayBadge.label.font = .monospacedDigitSystemFont(ofSize: 10, weight: .semibold)
        let rightHeader = horizontal([rightTitleLabel, flexibleSpace(), dayBadge], spacing: 6)
        rightHeader.alignment = .centerY

        // Active cycle info box
        cycleInfoTitleLabel.lineBreakMode = .byTruncatingTail
        cycleInfoCountdownLabel.font = .monospacedDigitSystemFont(ofSize: 10, weight: .medium)
        cycleInfoRangeLabel.font = .monospacedDigitSystemFont(ofSize: 10.5, weight: .regular)
        let cycleTop = horizontal([cycleInfoTitleLabel, flexibleSpace(), cycleInfoCountdownLabel], spacing: 6)
        cycleTop.alignment = .centerY
        let cycleContent = vertical([cycleTop, cycleInfoRangeLabel], spacing: 2)
        cycleContent.alignment = .leading
        fillWidth(cycleTop, in: cycleContent)
        fillWidth(cycleInfoRangeLabel, in: cycleContent)
        cycleInfoBox.boxType = .custom
        cycleInfoBox.cornerRadius = 8
        cycleInfoBox.borderWidth = 0.75
        cycleInfoBox.borderColor = Design.dynamicAlpha(Design.blue, 0.24, 0.36)
        cycleInfoBox.fillColor = Design.dynamicAlpha(Design.blue, 0.07, 0.14)
        cycleInfoBox.enablesHoverHighlight = false
        cycleInfoBox.addSubview(cycleContent)
        cycleContent.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            cycleContent.leadingAnchor.constraint(equalTo: cycleInfoBox.leadingAnchor, constant: 9),
            cycleContent.trailingAnchor.constraint(equalTo: cycleInfoBox.trailingAnchor, constant: -9),
            cycleContent.topAnchor.constraint(equalTo: cycleInfoBox.topAnchor, constant: 7),
            cycleContent.bottomAnchor.constraint(equalTo: cycleInfoBox.bottomAnchor, constant: -7)
        ])

        for btn in [startPillBtn, endPillBtn] {
            btn.target = self
        }
        let arrow = symbol("arrow.right", size: 10, color: Design.secondary)
        arrow.setContentHuggingPriority(.required, for: .horizontal)
        let datePillRow = horizontal([startPillBtn, arrow, endPillBtn], spacing: 6)
        datePillRow.alignment = .centerY
        datePillRow.distribution = .fill
        startPillBtn.widthAnchor.constraint(equalTo: endPillBtn.widthAnchor).isActive = true

        errorLabel.isHidden = true

        // Month navigation: Apple Calendar 经典左标题 + 右导航组（< 今天 >）
        for btn in [prevMonthBtn, nextMonthBtn, todayShortcutBtn] {
            btn.target = self
            btn.bezelStyle = .rounded
            btn.isBordered = false
            btn.isQuietAccessory = true
            btn.controlSize = .small
            btn.font = .systemFont(ofSize: 12, weight: .semibold)
            btn.contentTintColor = Design.secondary
        }
        todayShortcutBtn.font = .systemFont(ofSize: 10.5, weight: .medium)
        monthTitleLabel.font = .monospacedDigitSystemFont(ofSize: 12, weight: .semibold)
        monthTitleLabel.alignment = .left
        let monthNavGroup = horizontal([prevMonthBtn, todayShortcutBtn, nextMonthBtn], spacing: 2)
        monthNavGroup.alignment = .centerY
        let monthBar = horizontal([monthTitleLabel, flexibleSpace(), monthNavGroup], spacing: 6)
        monthBar.alignment = .centerY

        // Weekday header
        let weekdaySymbols = L10n.shared.isEnglish
            ? ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"]
            : ["一", "二", "三", "四", "五", "六", "日"]
        let dowViews = weekdaySymbols.map { sym -> NSTextField in
            let lbl = text(sym, size: 10, weight: .medium, color: Design.secondary)
            lbl.alignment = .center
            lbl.translatesAutoresizingMaskIntoConstraints = false
            lbl.widthAnchor.constraint(equalToConstant: DesignCalendarGridView.cellWidth).isActive = true
            return lbl
        }
        let dowRow = horizontal(dowViews, spacing: 0)
        dowRow.alignment = .centerY

        gridView.translatesAutoresizingMaskIntoConstraints = false
        gridView.onSelectDate = { [weak self] picked in
            self?.handleCalendarDatePick(picked)
        }
        gridView.onRequestMonthStep = { [weak self] delta in
            self?.stepMonth(by: delta)
        }

        let calContainer = vertical([monthBar, dowRow, gridView], spacing: 4)
        calContainer.alignment = .centerX
        fillWidth(monthBar, in: calContainer)

        let calBox = DesignCardBox()
        calBox.boxType = .custom
        calBox.cornerRadius = 8
        calBox.borderWidth = 0.5
        calBox.borderColor = Design.border
        calBox.fillColor = Design.subcard
        calBox.enablesHoverHighlight = false
        calBox.addSubview(calContainer)
        calContainer.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            calContainer.leadingAnchor.constraint(equalTo: calBox.leadingAnchor, constant: 8),
            calContainer.trailingAnchor.constraint(equalTo: calBox.trailingAnchor, constant: -8),
            calContainer.topAnchor.constraint(equalTo: calBox.topAnchor, constant: 7),
            calContainer.bottomAnchor.constraint(equalTo: calBox.bottomAnchor, constant: -6)
        ])

        applyButton.target = self
        applyButton.bezelStyle = .rounded
        applyButton.isBordered = false
        applyButton.bezelColor = Design.blue
        applyButton.keyEquivalent = "\r"
        applyButton.controlSize = .small
        applyButton.font = .systemFont(ofSize: 11.5, weight: .semibold)
        applyButton.translatesAutoresizingMaskIntoConstraints = false
        applyButton.heightAnchor.constraint(equalToConstant: 26).isActive = true

        hintLabel.lineBreakMode = .byTruncatingTail
        hintLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        let footerRow = horizontal([hintLabel, flexibleSpace(), applyButton], spacing: 8)
        footerRow.alignment = .centerY

        let rightStack = vertical([rightHeader, cycleInfoBox, datePillRow, errorLabel, calBox, footerRow], spacing: 8)
        rightStack.alignment = .leading
        rightStack.detachesHiddenViews = true
        for child in rightStack.arrangedSubviews {
            fillWidth(child, in: rightStack)
        }
        rightStack.translatesAutoresizingMaskIntoConstraints = false

        let rightPane = NSView()
        rightPane.translatesAutoresizingMaskIntoConstraints = false
        rightPane.addSubview(rightStack)
        NSLayoutConstraint.activate([
            rightPane.widthAnchor.constraint(equalToConstant: 276),
            rightStack.leadingAnchor.constraint(equalTo: rightPane.leadingAnchor, constant: 12),
            rightStack.trailingAnchor.constraint(equalTo: rightPane.trailingAnchor, constant: -12),
            rightStack.topAnchor.constraint(equalTo: rightPane.topAnchor, constant: 10),
            rightStack.bottomAnchor.constraint(equalTo: rightPane.bottomAnchor, constant: -10)
        ])

        let body = horizontal([leftPane, vDivider, rightPane], spacing: 0)
        body.alignment = .top
        body.translatesAutoresizingMaskIntoConstraints = false
        root.addSubview(body)
        NSLayoutConstraint.activate([
            body.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            body.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            body.topAnchor.constraint(equalTo: root.topAnchor),
            body.bottomAnchor.constraint(equalTo: root.bottomAnchor),
            vDivider.heightAnchor.constraint(equalTo: body.heightAnchor)
        ])

        self.view = root
        rebuildLeftList()
        refreshRightPane()
    }

    private func rebuildLeftList() {
        leftStack.arrangedSubviews.forEach {
            leftStack.removeArrangedSubview($0)
            $0.removeFromSuperview()
        }

        let quotaHeader = text(L10n.t("usage.custom.section.quota_cycles"), size: 10.5, weight: .semibold, color: Design.secondary)
        let quotaHeaderWrap = NSView()
        quotaHeaderWrap.translatesAutoresizingMaskIntoConstraints = false
        quotaHeaderWrap.addSubview(quotaHeader)
        quotaHeader.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            quotaHeader.leadingAnchor.constraint(equalTo: quotaHeaderWrap.leadingAnchor, constant: 8),
            quotaHeader.trailingAnchor.constraint(equalTo: quotaHeaderWrap.trailingAnchor, constant: -8),
            quotaHeader.topAnchor.constraint(equalTo: quotaHeaderWrap.topAnchor, constant: 2),
            quotaHeader.bottomAnchor.constraint(equalTo: quotaHeaderWrap.bottomAnchor, constant: -2)
        ])
        leftStack.addArrangedSubview(quotaHeaderWrap)
        fillWidth(quotaHeaderWrap, in: leftStack)

        for opt in cycleOptions {
            let row = UsageCustomPopoverRow(
                title: opt.menuTitle,
                subtitle: opt.subtitle,
                meta: opt.metaText,
                enabled: opt.isAvailable,
                selected: opt.isAvailable && opt.id == activeCycleId
            )
            row.onActivate = { [weak self] in
                self?.onSelectCycle?(opt)
            }
            leftStack.addArrangedSubview(row)
            fillWidth(row, in: leftStack)
        }

        let sep = divider()
        leftStack.addArrangedSubview(sep)
        fillWidth(sep, in: leftStack)
        leftStack.setCustomSpacing(6, after: sep)

        let presetHeader = text(L10n.t("usage.custom.section.calendar_presets"), size: 10.5, weight: .semibold, color: Design.secondary)
        let presetHeaderWrap = NSView()
        presetHeaderWrap.translatesAutoresizingMaskIntoConstraints = false
        presetHeaderWrap.addSubview(presetHeader)
        presetHeader.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            presetHeader.leadingAnchor.constraint(equalTo: presetHeaderWrap.leadingAnchor, constant: 8),
            presetHeader.trailingAnchor.constraint(equalTo: presetHeaderWrap.trailingAnchor, constant: -8),
            presetHeader.topAnchor.constraint(equalTo: presetHeaderWrap.topAnchor, constant: 2),
            presetHeader.bottomAnchor.constraint(equalTo: presetHeaderWrap.bottomAnchor, constant: -2)
        ])
        leftStack.addArrangedSubview(presetHeaderWrap)
        fillWidth(presetHeaderWrap, in: leftStack)

        let presetSpecs: [(UsagePage.CustomDatePreset, String)] = [
            (.thisMonth, L10n.t("usage.custom.preset.this_month")),
            (.lastMonth, L10n.t("usage.custom.preset.last_month")),
            (.last90Days, L10n.t("usage.custom.preset.last_90d"))
        ]
        for (preset, label) in presetSpecs {
            let isSel = (activeCycleId == nil && activeCalendarPreset == preset)
            let rangePreview = Self.presetRangePreview(for: preset, calendar: calendar)
            let row = UsageCustomPopoverRow(
                title: label,
                meta: rangePreview,
                selected: isSel,
                secondaryPreset: true
            )
            row.onActivate = { [weak self] in
                self?.onSelectPreset?(preset)
            }
            leftStack.addArrangedSubview(row)
            fillWidth(row, in: leftStack)
        }
    }

    private static func presetRangePreview(for preset: UsagePage.CustomDatePreset, calendar: Calendar) -> String {
        let today = Date()
        let start: Date
        let end: Date
        switch preset {
        case .thisMonth:
            let comps = calendar.dateComponents([.year, .month], from: today)
            start = calendar.date(from: comps) ?? today
            end = today
        case .lastMonth:
            let comps = calendar.dateComponents([.year, .month], from: today)
            let thisStart = calendar.date(from: comps) ?? today
            end = calendar.date(byAdding: .day, value: -1, to: thisStart) ?? today
            let prevComps = calendar.dateComponents([.year, .month], from: end)
            start = calendar.date(from: prevComps) ?? end
        case .last90Days:
            start = calendar.date(byAdding: .day, value: -89, to: today) ?? today
            end = today
        }
        let s = UsagePage.isoDayString(from: start)
        let e = UsagePage.isoDayString(from: end)
        let sShort = s.count >= 10 ? String(s.suffix(5)) : s
        let eShort = e.count >= 10 ? String(e.suffix(5)) : e
        return "\(sShort)–\(eShort)"
    }

    private func refreshRightPane() {
        let hasActiveCycle: Bool
        if let activeId = activeCycleId, let cyc = cycleOptions.first(where: { $0.id == activeId && $0.isAvailable }) {
            cycleInfoTitleLabel.stringValue = cyc.trendTitle
            cycleInfoCountdownLabel.stringValue = cyc.countdownText
            cycleInfoRangeLabel.stringValue = cyc.rangeSummaryText
            cycleInfoBox.isHidden = false
            hasActiveCycle = true
        } else {
            cycleInfoBox.isHidden = true
            hasActiveCycle = false
        }

        dayBadge.tint = hasActiveCycle ? Design.inactivePill : Design.blue

        startPillBtn.title = draftStartDate
        endPillBtn.title = draftEndDate
        startPillBtn.isFocusedEnd = pickingStart
        endPillBtn.isFocusedEnd = !pickingStart
        startPillBtn.isDimmedByCycle = hasActiveCycle
        endPillBtn.isDimmedByCycle = hasActiveCycle
        startPillBtn.needsDisplay = true
        endPillBtn.needsDisplay = true

        let startD = UsagePage.parseIsoDay(draftStartDate)
        let endD = UsagePage.parseIsoDay(draftEndDate)
        var isValid = false
        var daysCount = 0
        if let s = startD, let e = endD, draftStartDate <= draftEndDate {
            let sDay = calendar.startOfDay(for: s)
            let eDay = calendar.startOfDay(for: e)
            let diff = calendar.dateComponents([.day], from: sDay, to: eDay).day ?? 0
            daysCount = max(1, diff + 1)
            if daysCount <= UsagePage.maxCustomDateRangeDays {
                isValid = true
                errorLabel.isHidden = true
                dayBadge.title = daysCount == 1
                    ? L10n.t("usage.custom.single_day")
                    : L10n.t("usage.custom.days_count", ["days": daysCount])
                dayBadge.isHidden = false
            } else {
                errorLabel.stringValue = L10n.t("usage.custom.range_too_large", ["max": UsagePage.maxCustomDateRangeDays])
                errorLabel.isHidden = false
                dayBadge.isHidden = true
            }
        } else {
            errorLabel.stringValue = L10n.t("usage.custom.invalid_range")
            errorLabel.isHidden = false
            dayBadge.isHidden = true
        }
        applyButton.isEnabled = isValid

        monthTitleLabel.stringValue = L10n.shared.isEnglish
            ? Self.monthFormatterEn.string(from: displayedMonthStart)
            : Self.monthFormatterZh.string(from: displayedMonthStart)

        let selectedDate = (pickingStart ? startD : endD) ?? Date()
        gridView.configure(
            monthStart: displayedMonthStart,
            selectedDate: selectedDate,
            minDate: nil,
            maxDate: nil,
            rangeStartDate: startD,
            rangeEndDate: endD,
            pickerRole: pickingStart ? .rangeStart : .rangeEnd,
            isInvalid: !isValid
        )
    }

    private func handleCalendarDatePick(_ date: Date) {
        let iso = UsagePage.isoDayString(from: date)
        if pickingStart {
            draftStartDate = iso
            if draftEndDate < iso {
                draftEndDate = iso
            }
            pickingStart = false
        } else {
            if iso < draftStartDate {
                draftEndDate = draftStartDate
                draftStartDate = iso
            } else {
                draftEndDate = iso
            }
            pickingStart = true
        }
        activeCycleId = nil
        activeCalendarPreset = nil
        let comps = calendar.dateComponents([.year, .month], from: date)
        if let mStart = calendar.date(from: comps) {
            displayedMonthStart = mStart
        }
        rebuildLeftList()
        refreshRightPane()
    }

    private func stepMonth(by delta: Int) {
        if let next = calendar.date(byAdding: .month, value: delta, to: displayedMonthStart) {
            displayedMonthStart = next
            refreshRightPane()
        }
    }

    @objc private func focusStartPicker() {
        pickingStart = true
        activeCycleId = nil
        if let s = UsagePage.parseIsoDay(draftStartDate) {
            let comps = calendar.dateComponents([.year, .month], from: s)
            if let mStart = calendar.date(from: comps) { displayedMonthStart = mStart }
        }
        rebuildLeftList()
        refreshRightPane()
    }

    @objc private func focusEndPicker() {
        pickingStart = false
        activeCycleId = nil
        if let e = UsagePage.parseIsoDay(draftEndDate) {
            let comps = calendar.dateComponents([.year, .month], from: e)
            if let mStart = calendar.date(from: comps) { displayedMonthStart = mStart }
        }
        rebuildLeftList()
        refreshRightPane()
    }

    @objc private func prevMonth() { stepMonth(by: -1) }
    @objc private func nextMonth() { stepMonth(by: 1) }

    @objc private func pickToday() {
        handleCalendarDatePick(Date())
    }

    @objc private func applyDateRange() {
        guard applyButton.isEnabled else { return }
        onApplyDates?(draftStartDate, draftEndDate)
    }
}
