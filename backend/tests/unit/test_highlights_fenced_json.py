from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from pydantic import ValidationError

from app.services import meeting_intelligence as intelligence


def _client(parse):
    return SimpleNamespace(beta=SimpleNamespace(chat=SimpleNamespace(
        completions=SimpleNamespace(parse=parse)
    )))


def _invalid_json_response(raw):
    def parse(**kwargs):
        return intelligence.HighlightsExtraction.model_validate_json(raw)
    return parse


def test_fenced_json_is_validated_for_timed_highlights(monkeypatch):
    raw = '```json\n{"chapters": [], "action_items": [], "key_questions": []}\n```'
    monkeypatch.setattr(intelligence, "_client", _client(_invalid_json_response(raw)))
    monkeypatch.setattr(intelligence, "_timed_evidence_windows", lambda segments: ["timed"])
    assert intelligence.MeetingIntelligenceService().extract_highlights("", segments=[object()]) == {
        "chapters": [], "action_items": [], "key_questions": []
    }


def test_fenced_json_inside_prose_is_validated_for_timed_highlights(monkeypatch):
    raw = "**Análisis de la reunión.**\n\n```json\n{\"chapters\": [], \"action_items\": [], \"key_questions\": []}\n```\n\n*Nota: usa el transcript original.*"
    monkeypatch.setattr(intelligence, "_client", _client(_invalid_json_response(raw)))
    monkeypatch.setattr(intelligence, "_timed_evidence_windows", lambda segments: ["timed"])
    assert intelligence.MeetingIntelligenceService().extract_highlights("", segments=[object()]) == {
        "chapters": [], "action_items": [], "key_questions": []
    }


def test_prose_without_fenced_json_keeps_prior_behavior(monkeypatch):
    raw = "**Análisis de la reunión sin JSON.**"
    monkeypatch.setattr(intelligence, "_client", _client(_invalid_json_response(raw)))
    monkeypatch.setattr(intelligence, "_timed_evidence_windows", lambda segments: ["timed"])
    with pytest.raises(ValidationError):
        intelligence.MeetingIntelligenceService().extract_highlights("", segments=[object()])


def test_first_fenced_json_block_is_selected(monkeypatch):
    raw = '```json\n{"chapters": [], "action_items": [], "key_questions": []}\n```\n```json\n{"chapters": [{"title": "Later"}]}\n```'
    monkeypatch.setattr(intelligence, "_client", _client(_invalid_json_response(raw)))
    monkeypatch.setattr(intelligence, "_timed_evidence_windows", lambda segments: ["timed"])
    assert intelligence.MeetingIntelligenceService().extract_highlights("", segments=[object()]) == {
        "chapters": [], "action_items": [], "key_questions": []
    }


def test_unescaped_control_character_in_string_is_repaired(monkeypatch):
    # The provider emitted a literal newline inside a string value; pydantic-core's
    # strict JSON parser rejects it with json_invalid "control character".
    raw = (
        '{\n "chapters": [\n  {"title": "Topic", "description": "line one\nline two", '
        '"timestamp_start": 5065.006\n }\n ]\n}'
    )
    monkeypatch.setattr(intelligence, "_client", _client(_invalid_json_response(raw)))
    monkeypatch.setattr(intelligence, "_timed_evidence_windows", lambda segments: ["timed"])
    result = intelligence.MeetingIntelligenceService().extract_highlights("", segments=[object()])
    assert result["action_items"] == []
    assert result["key_questions"] == []
    assert result["chapters"][0]["title"] == "Topic"
    assert result["chapters"][0]["description"] == "line one\nline two"
    assert result["chapters"][0]["timestamp_start"] == 5065.006


def test_truncated_json_still_fails_for_timed_highlights(monkeypatch):
    raw = '{"chapters": [{"title": "Topic", "description": "unterminated'
    monkeypatch.setattr(intelligence, "_client", _client(_invalid_json_response(raw)))
    monkeypatch.setattr(intelligence, "_timed_evidence_windows", lambda segments: ["timed"])
    with pytest.raises(ValidationError):
        intelligence.MeetingIntelligenceService().extract_highlights("", segments=[object()])


def test_existing_parsed_response_is_preserved(monkeypatch):
    parsed = intelligence.HighlightsExtraction(chapters=[{"title": "Topic", "timestamp_start": 0}])
    parse = Mock(return_value=SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(parsed=parsed))]))
    monkeypatch.setattr(intelligence, "_client", _client(parse))
    assert intelligence.MeetingIntelligenceService().extract_highlights("transcript") == parsed.model_dump()
    parse.assert_called_once()


def test_invalid_fenced_schema_does_not_return_partial_timed_results(monkeypatch):
    raw = '```json\n{"chapters": [{"title": "Missing timestamp"}]}\n```'
    monkeypatch.setattr(intelligence, "_client", _client(_invalid_json_response(raw)))
    monkeypatch.setattr(intelligence, "_timed_evidence_windows", lambda segments: ["timed"])
    with pytest.raises(ValidationError):
        intelligence.MeetingIntelligenceService().extract_highlights("", segments=[object()])
