# SPDX-License-Identifier: AGPL-3.0-only
"""Public service contract for bounded transcript-only intelligence requests."""

import json
from types import SimpleNamespace

import pytest

from app.services import meeting_intelligence


def _response(data):
    return SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(parsed=SimpleNamespace(model_dump=lambda: data)))]
    )


def test_long_transcript_highlights_cover_every_character_in_bounded_requests(monkeypatch):
    # A long unbroken UTF-8 token also has to remain intact across requests.
    transcript = "[0.0] Speaker: " + "ñ" * 5100 + "\n[90.0] Speaker: final question?"
    requests = []

    def parse(**kwargs):
        requests.append(kwargs)
        index = len(requests)
        return _response(
            {
                "chapters": [{"title": f"chapter {index}", "timestamp_start": float(index)}],
                "action_items": [{"content": f"action {index}", "timestamp": float(index)}],
                "key_questions": [{"content": f"question {index}", "timestamp": float(index)}],
            }
        )

    monkeypatch.setattr(
        meeting_intelligence, "_client",
        SimpleNamespace(beta=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(parse=parse)))),
    )

    result = meeting_intelligence.intelligence_service.extract_highlights(transcript)

    assert len(requests) > 1
    assert "".join(request["messages"][1]["content"] for request in requests) == transcript
    assert all(
        len(request["messages"][1]["content"].encode("utf-8")) <= 4096
        for request in requests
    )
    assert [chapter["title"] for chapter in result["chapters"]] == [
        f"chapter {index}" for index in range(1, len(requests) + 1)
    ]
    assert [action["content"] for action in result["action_items"]] == [
        f"action {index}" for index in range(1, len(requests) + 1)
    ]
    assert [question["content"] for question in result["key_questions"]] == [
        f"question {index}" for index in range(1, len(requests) + 1)
    ]


def test_long_transcript_structured_output_covers_every_character_and_aggregates(monkeypatch):
    transcript = "".join(f"[{index}.0] Speaker: sentence {index}\n" for index in range(450))
    requests = []

    def parse(**kwargs):
        requests.append(kwargs)
        index = len(requests)
        return _response(
            {
                "meeting_type": "generic",
                "summary": f"summary {index}",
                "topics": [{"title": f"topic {index}", "summary": "evidence"}],
                "decisions": [f"decision {index}"],
                "follow_ups": [f"follow-up {index}"],
            }
        )

    monkeypatch.setattr(
        meeting_intelligence, "_client",
        SimpleNamespace(beta=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(parse=parse)))),
    )

    result = meeting_intelligence.intelligence_service.extract_structured_output(transcript, "generic")

    assert len(requests) > 1
    assert "".join(request["messages"][1]["content"] for request in requests) == transcript
    assert all("only this transcript window" in request["messages"][0]["content"] for request in requests)
    assert all(
        len(request["messages"][1]["content"].encode("utf-8")) <= 4096
        for request in requests
    )
    assert [topic["title"] for topic in result["topics"]] == [
        f"topic {index}" for index in range(1, len(requests) + 1)
    ]
    assert result["decisions"] == [f"decision {index}" for index in range(1, len(requests) + 1)]
    assert result["follow_ups"] == [f"follow-up {index}" for index in range(1, len(requests) + 1)]
    assert result["summary"] == "\n\n".join(
        f"summary {index}" for index in range(1, len(requests) + 1)
    )


@pytest.mark.parametrize("meeting_type", ["generic", "standup"])
def test_typed_extraction_supplies_schema_to_gateways_that_ignore_response_format(monkeypatch, meeting_type):
    transcript = "Speaker: We approved the synthetic inventory plan."
    model = meeting_intelligence.MEETING_TYPE_PROMPTS[meeting_type]["model"]
    expected = {"summary": "Inventory plan approved."} if meeting_type == "generic" else {"updates": []}

    def parse(**kwargs):
        system, user = kwargs["messages"]
        assert system["role"] == "system"
        assert user == {"role": "user", "content": transcript}
        assert kwargs["response_format"] is model
        _, marker, schema = system["content"].partition("including all required fields:\n")
        assert marker, "Gateway needs the schema in the prompt, not just response_format"
        assert json.loads(schema) == model.model_json_schema()
        return _response(model.model_validate(expected).model_dump())

    monkeypatch.setattr(
        meeting_intelligence, "_client",
        SimpleNamespace(beta=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(parse=parse)))),
    )

    assert meeting_intelligence.intelligence_service.extract_structured_output(
        transcript, meeting_type
    ) == model.model_validate(expected).model_dump()


def test_short_transcript_keeps_existing_single_request_shape_for_both_stages(monkeypatch):
    requests = []
    expected = {"chapters": [], "action_items": [], "key_questions": []}

    def parse(**kwargs):
        requests.append(kwargs)
        return _response(expected)

    monkeypatch.setattr(
        meeting_intelligence, "_client",
        SimpleNamespace(beta=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(parse=parse)))),
    )

    assert meeting_intelligence.intelligence_service.extract_highlights("[0.0] Speaker: hello") == expected
    assert meeting_intelligence.intelligence_service.extract_structured_output("[0.0] Speaker: hello", "standup") == expected
    assert [request["messages"][1]["content"] for request in requests] == [
        "[0.0] Speaker: hello",
        "[0.0] Speaker: hello",
    ]
    assert [request["response_format"] for request in requests] == [
        meeting_intelligence.HighlightsExtraction,
        meeting_intelligence.StandupOutput,
    ]
    assert all(request["temperature"] == 0.2 for request in requests)


def test_structured_model_override_only_affects_typed_extraction(monkeypatch):
    transcript = "[0.0] Speaker: " + "word " * 2000
    requests = []
    monkeypatch.setattr(
        meeting_intelligence,
        "settings",
        SimpleNamespace(OPENAI_MODEL="summary-model", STRUCTURED_OUTPUT_MODEL="schema-model"),
    )

    def parse(**kwargs):
        requests.append(kwargs)
        if kwargs["response_format"] is meeting_intelligence.HighlightsExtraction:
            return _response({"chapters": [], "action_items": [], "key_questions": []})
        index = len([request for request in requests if request["response_format"] is meeting_intelligence.GenericOutput])
        parsed = kwargs["response_format"].model_validate({"summary": f"window {index}"})
        return _response(parsed.model_dump())

    monkeypatch.setattr(
        meeting_intelligence, "_client",
        SimpleNamespace(beta=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(parse=parse)))),
    )

    assert meeting_intelligence.intelligence_service.extract_highlights("[0.0] Speaker: hello") == {
        "chapters": [], "action_items": [], "key_questions": [],
    }
    result = meeting_intelligence.intelligence_service.extract_structured_output(transcript, "generic")

    highlights, *structured = requests
    assert highlights["model"] == "summary-model"
    assert len(structured) > 1
    assert all(request["model"] == "schema-model" for request in structured)
    assert "".join(request["messages"][1]["content"] for request in structured) == transcript
    assert result["summary"] == "\n\n".join(f"window {i}" for i in range(1, len(structured) + 1))
    assert set(result) == {"meeting_type", "summary", "topics", "decisions", "follow_ups"}


def test_unset_structured_model_keeps_existing_model_for_both_stages(monkeypatch):
    requests = []
    monkeypatch.setattr(
        meeting_intelligence,
        "settings",
        SimpleNamespace(OPENAI_MODEL="summary-model", STRUCTURED_OUTPUT_MODEL=""),
    )

    def parse(**kwargs):
        requests.append(kwargs)
        if kwargs["response_format"] is meeting_intelligence.HighlightsExtraction:
            return _response({"chapters": [], "action_items": [], "key_questions": []})
        parsed = kwargs["response_format"].model_validate({"summary": "English summary"})
        return _response(parsed.model_dump())

    monkeypatch.setattr(
        meeting_intelligence, "_client",
        SimpleNamespace(beta=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(parse=parse)))),
    )

    meeting_intelligence.intelligence_service.extract_highlights("[0.0] Speaker: hello")
    result = meeting_intelligence.intelligence_service.extract_structured_output("[0.0] Speaker: hello", "generic")

    assert [request["model"] for request in requests] == ["summary-model", "summary-model"]
    assert result["summary"] == "English summary"


@pytest.mark.parametrize(
    ("meeting_type", "fields"),
    [
        ("grooming", {"sprint_name": "Sprint", "items": ["story"]}),
        ("standup", {"items": ["update"]}),
        ("retro", {"went_well": ["win"], "to_improve": ["gap"], "action_items": ["act"]}),
        (
            "one_on_one",
            {"talking_points": ["point"], "decisions": ["decision"],
             "follow_ups": ["follow-up"], "career_notes": ["note"]},
        ),
    ],
)
def test_long_transcript_preserves_typed_fields_for_existing_meeting_types(
    monkeypatch, meeting_type, fields
):
    transcript = "[0.0] Speaker: " + "text " * 1800
    requests = []

    def parse(**kwargs):
        requests.append(kwargs)
        return _response({"meeting_type": meeting_type, **fields})

    monkeypatch.setattr(
        meeting_intelligence, "_client",
        SimpleNamespace(beta=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(parse=parse)))),
    )

    output = meeting_intelligence.intelligence_service.extract_structured_output(
        transcript, meeting_type
    )

    assert len(requests) > 1
    assert "".join(request["messages"][1]["content"] for request in requests) == transcript
    assert all(len(request["messages"][1]["content"].encode()) <= 4096 for request in requests)
    for key, value in fields.items():
        assert output[key] == (value * len(requests) if isinstance(value, list) else value)


def test_failed_window_does_not_return_partial_highlights(monkeypatch):
    calls = []

    def parse(**kwargs):
        calls.append(kwargs)
        if len(calls) == 2:
            raise TimeoutError("Request timed out.")
        return _response({"chapters": [], "action_items": [], "key_questions": []})

    monkeypatch.setattr(
        meeting_intelligence, "_client",
        SimpleNamespace(beta=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(parse=parse)))),
    )

    with pytest.raises(TimeoutError, match="Request timed out"):
        meeting_intelligence.intelligence_service.extract_highlights("[0.0] Speaker: " + "word " * 2000)
    assert len(calls) == 2


def test_localized_generic_summary_is_validated_and_preserved_across_windows(monkeypatch):
    transcript = "[0.0] Speaker: " + "word " * 1300
    requests = []

    def parse(**kwargs):
        requests.append(kwargs)
        index = len(requests)
        payload = (
            {"summary": "English window 1"}
            if index == 1 else {"resumen_ejecutivo": f"Resumen de ventana {index}"}
        )
        parsed = kwargs["response_format"].model_validate(payload)
        return _response(parsed.model_dump())

    monkeypatch.setattr(
        meeting_intelligence, "_client",
        SimpleNamespace(beta=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(parse=parse)))),
    )

    result = meeting_intelligence.intelligence_service.extract_structured_output(transcript, "generic")

    assert len(requests) > 1
    assert "".join(request["messages"][1]["content"] for request in requests) == transcript
    assert result["summary"] == "\n\n".join(
        ["English window 1", *(f"Resumen de ventana {index}" for index in range(2, len(requests) + 1))]
    )
    assert set(result) == {"meeting_type", "summary", "topics", "decisions", "follow_ups"}
    assert "summary" in meeting_intelligence.GenericOutput.model_json_schema()["properties"]


def test_english_generic_summary_remains_valid_for_short_requests(monkeypatch):
    requests = []

    def parse(**kwargs):
        requests.append(kwargs)
        parsed = kwargs["response_format"].model_validate({"summary": "English summary"})
        return _response(parsed.model_dump())

    monkeypatch.setattr(
        meeting_intelligence, "_client",
        SimpleNamespace(beta=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(parse=parse)))),
    )

    result = meeting_intelligence.intelligence_service.extract_structured_output(
        "[0.0] Speaker: hello", "generic"
    )

    assert result["summary"] == "English summary"
    assert len(requests) == 1
    assert requests[0]["messages"][1]["content"] == "[0.0] Speaker: hello"


@pytest.mark.parametrize(
    "bad_payload",
    [
        {"resumen": "unknown key"},
        {"meeting_title": "synthetic title"},
        {"meeting_summary": {"main_topics": ["synthetic topic"]}},
    ],
)
def test_unknown_generic_summary_key_fails_long_stage_without_partial_result(monkeypatch, bad_payload):
    requests = []

    def parse(**kwargs):
        requests.append(kwargs)
        payload = {"summary": "first window"} if len(requests) == 1 else bad_payload
        parsed = kwargs["response_format"].model_validate(payload)
        return _response(parsed.model_dump())

    monkeypatch.setattr(
        meeting_intelligence, "_client",
        SimpleNamespace(beta=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(parse=parse)))),
    )

    with pytest.raises(ValueError, match="summary"):
        meeting_intelligence.intelligence_service.extract_structured_output(
            "[0.0] Speaker: " + "word " * 1300, "generic"
        )
    assert len(requests) == 2


@pytest.mark.parametrize(
    ("response_text", "expected_summary"),
    [
        ('```json\n{"summary": "Second window"}\n```', "Second window"),
        ('```json\n{"meeting_title": "Missing summary"}\n```', None),
        ('```json\n{"summary": "Ambiguous"}\n```\n```json\n{"summary": "Another"}\n```', None),
    ],
)
def test_structured_window_recovers_only_a_single_schema_valid_fenced_object(
    monkeypatch, response_text, expected_summary
):
    requests = []

    def parse(**kwargs):
        requests.append(kwargs)
        content = '{"summary": "First window"}' if len(requests) == 1 else response_text
        return _response(kwargs["response_format"].model_validate_json(content).model_dump())

    monkeypatch.setattr(
        meeting_intelligence, "_client",
        SimpleNamespace(beta=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(parse=parse)))),
    )
    extract = meeting_intelligence.intelligence_service.extract_structured_output
    transcript = "word " * 1000
    if expected_summary is None:
        with pytest.raises(ValueError, match="Invalid JSON"):
            extract(transcript, "generic")
    else:
        assert extract(transcript, "generic")["summary"] == "First window\n\n" + expected_summary
    assert len(requests) == 2
    assert "".join(request["messages"][1]["content"] for request in requests) == transcript


def test_short_invalid_generic_output_fails_without_minimal_fallback(monkeypatch):
    requests = []

    def parse(**kwargs):
        requests.append(kwargs)
        kwargs["response_format"].model_validate({"resumen": "unknown key"})
        pytest.fail("the response must not validate")

    monkeypatch.setattr(
        meeting_intelligence, "_client",
        SimpleNamespace(beta=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(parse=parse)))),
    )

    with pytest.raises(ValueError, match="summary"):
        meeting_intelligence.intelligence_service.extract_structured_output(
            "[0.0] Speaker: hello", "generic"
        )
    assert len(requests) == 1


@pytest.mark.parametrize("recovers", [True, False])
def test_structured_extraction_retries_only_the_window_with_malformed_json(monkeypatch, recovers):
    requests = []

    def parse(**kwargs):
        requests.append(kwargs)
        if len(requests) == 1:
            content = '{"summary": "First"}'
        elif len(requests) == 3 and recovers:
            content = '{"summary": "Second"}'
        else:
            content = '{"summary": "synthetic private content",}'
        return _response(kwargs["response_format"].model_validate_json(content).model_dump())

    monkeypatch.setattr(
        meeting_intelligence, "_client",
        SimpleNamespace(beta=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(parse=parse)))),
    )
    transcript = "word " * 1000
    extract = meeting_intelligence.intelligence_service.extract_structured_output
    if recovers:
        assert extract(transcript, "generic")["summary"] == "First\n\nSecond"
    else:
        with pytest.raises(ValueError) as error:
            extract(transcript, "generic")
        assert str(error.value) == "Structured extraction window 2/2: Invalid JSON after 2 attempts"
    assert len(requests) == 3
    assert requests[1] == requests[2]
    assert "".join(r["messages"][1]["content"] for r in requests[:2]) == transcript


@pytest.mark.parametrize("case", ["localized", "retry", "exhausted", "canonical"])
def test_generic_topic_summary(monkeypatch, case):
    requests = []

    def parse(**kwargs):
        requests.append(kwargs["messages"])
        topic = {"title": "private topic"}
        if case == "localized":
            topic["resumen"] = "Second topic"
        elif case == "canonical":
            topic.update(summary="Second topic", resumen="ignored")
        elif case == "retry" and len(requests) == 3:
            topic["summary"] = "Second topic"
        payload = (
            {"summary": "First", "topics": [{"title": "A", "summary": "Saved"}]}
            if len(requests) == 1 else
            {"summary": "Second", "topics": [{"title": "B", "summary": "First topic"}, topic]}
        )
        return _response(kwargs["response_format"].model_validate(payload).model_dump())

    monkeypatch.setattr(meeting_intelligence._client.beta.chat.completions, "parse", parse)
    extract = meeting_intelligence.intelligence_service.extract_structured_output
    transcript = "word " * 1000
    if case == "exhausted":
        with pytest.raises(ValueError, match="Resume processing") as error:
            extract(transcript, "generic")
        assert "private topic" not in str(error.value)
        assert "2/2" in str(error.value)
    else:
        result = extract(transcript, "generic")
        assert result["summary"] == "First\n\nSecond"
        assert [t["summary"] for t in result["topics"]] == ["Saved", "First topic", "Second topic"]
        assert "resumen" not in result["topics"][-1]
    assert "".join(messages[1]["content"] for messages in requests[:2]) == transcript
    if case in ("retry", "exhausted"):
        assert len(requests) == 3
        assert requests[1][1] == requests[2][1]
        assert "summary" in requests[2][0]["content"]
    else:
        assert len(requests) == 2


@pytest.mark.parametrize("empty_choice", [False, True])
def test_structured_extraction_retries_only_the_empty_window(monkeypatch, empty_choice):
    requests = []
    empty = SimpleNamespace(parsed=None, content=None, refusal=None, tool_calls=None)

    def parse(**kwargs):
        requests.append(kwargs)
        if len(requests) == 2:
            return SimpleNamespace(choices=[] if empty_choice else [SimpleNamespace(message=empty)])
        summary = "First" if len(requests) == 1 else "Second"
        return _response({"meeting_type": "generic", "summary": summary})

    monkeypatch.setattr(
        meeting_intelligence, "_client",
        SimpleNamespace(beta=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(parse=parse)))),
    )
    transcript = "word " * 1000
    output = meeting_intelligence.intelligence_service.extract_structured_output(transcript, "generic")
    assert output["summary"] == "First\n\nSecond"
    assert len(requests) == 3
    assert requests[1] == requests[2]
    assert "".join(r["messages"][1]["content"] for r in requests[:2]) == transcript


@pytest.mark.parametrize(
    ("content", "refusal", "tool_calls", "attempts", "reason"),
    [
        (None, None, None, 2, "empty response after 2 attempts"),
        (" \t", None, None, 2, "empty response after 2 attempts"),
        (None, "synthetic private refusal", None, 1, "provider refused"),
        ("synthetic private response", None, None, 1, "nonempty response was not parsed"),
        (None, None, [object()], 1, "unexpected tool call"),
    ],
)
def test_unusable_structured_window_fails_without_partial_output_or_content_in_error(
    monkeypatch, content, refusal, tool_calls, attempts, reason
):
    requests = []

    def parse(**kwargs):
        requests.append(kwargs)
        if len(requests) == 1:
            return _response({"meeting_type": "generic", "summary": "First"})
        if content and not content.strip():
            # The SDK parses truthy content before returning the message.
            kwargs["response_format"].model_validate_json(content)
        message = SimpleNamespace(parsed=None, content=content, refusal=refusal, tool_calls=tool_calls)
        return SimpleNamespace(choices=[SimpleNamespace(message=message)])

    monkeypatch.setattr(
        meeting_intelligence, "_client",
        SimpleNamespace(beta=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(parse=parse)))),
    )
    with pytest.raises(ValueError) as error:
        meeting_intelligence.intelligence_service.extract_structured_output("word " * 1000, "generic")
    assert str(error.value) == f"Structured extraction window 2/2: {reason}"
    assert len(requests) == 1 + attempts
    if attempts == 2:
        assert requests[1] == requests[2]
