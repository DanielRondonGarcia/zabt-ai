# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (C) 2025-2026 Afeef Janjua
# Re-export everything from base models (preserves all existing imports)
from app.models.base import (
    TranscriptionType,
    TranscriptionBackend,
    SummaryTemplate,
    SummaryTemplateRead,
    SummaryTemplateListItem,
    Group,
    GroupMemberRole,
    GroupMembership,
    MeetingMembership,
    GroupMemberRead,
    GroupUserSearchRead,
    GroupRead,
    GroupCreate,
    GroupUpdate,
    UserTier,
    UserBase,
    User,
    AuthSession,
    MeetingBase,
    Meeting,
    TranscriptSegment,
    VisualSegment,
    StyleProfileBase,
    StyleProfile,
    StyleProfileCreate,
    StyleProfileRead,
    SubscriptionTier,
    Subscription,
    MeetingCreate,
    TranscriptWordRead,
    TranscriptSegmentRead,
    SpeakerBreakdown,
    MeetingRead,
    MeetingSummaryUpdate,
)

# Re-export new integration models
from app.models.integration import (
    IntegrationProvider,
    IntegrationStatus,
    Integration,
    IntegrationRead,
    IntegrationConnectResponse,
)

# Re-export external authentication identity models
from app.models.external_identity import (
    ExternalIdentityProvider,
    ExternalIdentity,
)

# Re-export global Microsoft OIDC configuration models
from app.models.microsoft_oidc_configuration import (
    MicrosoftOidcProvider,
    MicrosoftOidcConfiguration,
)

# Re-export email share models
from app.models.email_share import (
    EmailShareStatus,
    EmailShare,
    EmailShareRead,
    EmailShareCreate,
)

# Re-export new calendar event models
from app.models.calendar_event import (
    ConferencingPlatform,
    BotStatus,
    CalendarEvent,
    CalendarEventRead,
    CalendarEventUpdate,
)

# Re-export bot job models
from app.models.bot_job import (
    BotJobStatus,
    BotJobInfra,
    BotJob,
    BotJobRead,
)

# Re-export device models
from app.models.device import (
    Device,
    DeviceCreate,
    DeviceRead,
)

from app.models.processing_audit import (
    MeetingProcessingAuditRead,
    MeetingProcessingEvent,
    MeetingProcessingEventRead,
    MeetingProcessingRun,
    MeetingProcessingRunRead,
)

from app.models.ai_chat import (
    AIChatConversation,
    AIChatConversationDetail,
    AIChatConversationSummary,
    AIChatMessage,
    AIChatMessageRead,
    AIChatSourceRead,
)

from app.models.mcp_token import MCPToken

from app.models.mcp_oauth import (
    MCPAccessToken,
    MCPClientRegistration,
    MCPGrant,
    MCPRefreshToken,
)

from app.models.authentication_configuration import (
    AuthenticationConfiguration,
    UserLoginMode,
)

from app.models.ai_provider import (
    AIProviderConfiguration,
    CustomAIProvider,
)

from app.models.storage_configuration import (
    StorageConfiguration,
    StorageConfigurationRead,
    StorageConfigurationUpdate,
    StorageProvider,
)

__all__ = [
    # base
    "TranscriptionType",
    "TranscriptionBackend",
    "SummaryTemplate",
    "SummaryTemplateRead",
    "SummaryTemplateListItem",
    "Group",
    "GroupMemberRole",
    "GroupMembership",
    "MeetingMembership",
    "GroupMemberRead",
    "GroupUserSearchRead",
    "GroupRead",
    "GroupCreate",
    "GroupUpdate",
    "UserTier",
    "UserBase",
    "User",
    "AuthSession",
    "MeetingBase",
    "Meeting",
    "TranscriptSegment",
    "VisualSegment",
    "StyleProfileBase",
    "StyleProfile",
    "StyleProfileCreate",
    "StyleProfileRead",
    "SubscriptionTier",
    "Subscription",
    "MeetingCreate",
    "TranscriptWordRead",
    "TranscriptSegmentRead",
    "SpeakerBreakdown",
    "MeetingRead",
    "MeetingSummaryUpdate",
    # integration
    "IntegrationProvider",
    "IntegrationStatus",
    "Integration",
    "IntegrationRead",
    "IntegrationConnectResponse",
    # external identities
    "ExternalIdentityProvider",
    "ExternalIdentity",
    # Microsoft OIDC configuration
    "MicrosoftOidcProvider",
    "MicrosoftOidcConfiguration",
    # email_share
    "EmailShareStatus",
    "EmailShare",
    "EmailShareRead",
    "EmailShareCreate",
    # calendar_event
    "ConferencingPlatform",
    "BotStatus",
    "CalendarEvent",
    "CalendarEventRead",
    "CalendarEventUpdate",
    # bot_job
    "BotJobStatus",
    "BotJobInfra",
    "BotJob",
    "BotJobRead",
    # device
    "Device",
    "DeviceCreate",
    "DeviceRead",
    # processing audit
    "MeetingProcessingAuditRead",
    "MeetingProcessingEvent",
    "MeetingProcessingEventRead",
    "MeetingProcessingRun",
    "MeetingProcessingRunRead",
    # ai chat conversations
    "AIChatConversation",
    "AIChatConversationDetail",
    "AIChatConversationSummary",
    "AIChatMessage",
    "AIChatMessageRead",
    "AIChatSourceRead",
    # MCP
    "MCPToken",
    "MCPClientRegistration",
    "MCPGrant",
    "MCPAccessToken",
    "MCPRefreshToken",
    # authentication mode
    "AuthenticationConfiguration",
    "UserLoginMode",
    # per-user AI provider
    "AIProviderConfiguration",
    "CustomAIProvider",
    # global storage configuration
    "StorageProvider",
    "StorageConfiguration",
    "StorageConfigurationUpdate",
    "StorageConfigurationRead",
]
