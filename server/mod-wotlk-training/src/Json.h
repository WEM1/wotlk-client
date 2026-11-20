// A small JSON reader for the training's playbooks (server/playbooks/*.json). The core builds with
// BOOST_BIND_NO_PLACEHOLDERS, which boost::property_tree's JSON parser cannot compile with, and its
// fkYAML is linked into a tool only. Objects keep their order; numbers are doubles; \uXXXX escapes
// become UTF-8.

#ifndef MOD_WOTLK_TRAINING_JSON_H
#define MOD_WOTLK_TRAINING_JSON_H

#include <cstdlib>
#include <stdexcept>
#include <string>
#include <vector>

namespace TrainingJson
{
    struct Value
    {
        enum class Type { Null, Bool, Number, String, Array, Object } type = Type::Null;
        bool boolean = false;
        double number = 0.0;
        std::string string;
        std::vector<Value> array;
        // An object's members in order: keys[i] names values[i] (a pair of the incomplete Value is not allowed).
        std::vector<std::string> keys;
        std::vector<Value> values;

        Value const* get(std::string const& key) const
        {
            for (size_t i = 0; i < keys.size(); ++i)
                if (keys[i] == key)
                    return &values[i];
            return nullptr;
        }
        double num(std::string const& key, double fallback) const
        {
            Value const* v = get(key);
            return v && v->type == Type::Number ? v->number : fallback;
        }
        std::string str(std::string const& key, std::string const& fallback) const
        {
            Value const* v = get(key);
            return v && v->type == Type::String ? v->string : fallback;
        }
    };

    class Parser
    {
    public:
        explicit Parser(std::string const& text) : _text(text) { }

        Value parse()
        {
            Value value = parseValue();
            skip();
            if (_at != _text.size())
                fail("text after the value");
            return value;
        }

    private:
        [[noreturn]] void fail(char const* what) const { throw std::runtime_error(std::string("JSON: ") + what + " at " + std::to_string(_at)); }

        void skip()
        {
            while (_at < _text.size() && (_text[_at] == ' ' || _text[_at] == '\n' || _text[_at] == '\r' || _text[_at] == '\t'))
                ++_at;
        }

        bool take(char c)
        {
            skip();
            if (_at < _text.size() && _text[_at] == c)
            {
                ++_at;
                return true;
            }
            return false;
        }

        void expect(char c)
        {
            if (!take(c))
                fail("unexpected character");
        }

        std::string parseString()
        {
            expect('"');
            std::string out;
            while (_at < _text.size() && _text[_at] != '"')
            {
                char c = _text[_at++];
                if (c != '\\')
                {
                    out += c;
                    continue;
                }
                if (_at >= _text.size())
                    fail("escape at the end");
                char e = _text[_at++];
                switch (e)
                {
                    case 'n': out += '\n'; break;
                    case 't': out += '\t'; break;
                    case 'r': out += '\r'; break;
                    case 'b': out += '\b'; break;
                    case 'f': out += '\f'; break;
                    case 'u':
                    {
                        if (_at + 4 > _text.size())
                            fail("short \\u escape");
                        unsigned code = std::strtoul(_text.substr(_at, 4).c_str(), nullptr, 16);
                        _at += 4;
                        if (code < 0x80)
                            out += char(code);
                        else if (code < 0x800)
                        {
                            out += char(0xC0 | (code >> 6));
                            out += char(0x80 | (code & 0x3F));
                        }
                        else
                        {
                            out += char(0xE0 | (code >> 12));
                            out += char(0x80 | ((code >> 6) & 0x3F));
                            out += char(0x80 | (code & 0x3F));
                        }
                        break;
                    }
                    default: out += e; break; // \" \\ \/
                }
            }
            if (_at >= _text.size())
                fail("unterminated string");
            ++_at;
            return out;
        }

        Value parseValue()
        {
            skip();
            if (_at >= _text.size())
                fail("unexpected end");
            Value value;
            char c = _text[_at];
            if (c == '{')
            {
                ++_at;
                value.type = Value::Type::Object;
                if (take('}'))
                    return value;
                do
                {
                    skip();
                    std::string key = parseString();
                    expect(':');
                    value.keys.push_back(std::move(key));
                    value.values.push_back(parseValue());
                } while (take(','));
                expect('}');
            }
            else if (c == '[')
            {
                ++_at;
                value.type = Value::Type::Array;
                if (take(']'))
                    return value;
                do
                    value.array.push_back(parseValue());
                while (take(','));
                expect(']');
            }
            else if (c == '"')
            {
                value.type = Value::Type::String;
                value.string = parseString();
            }
            else if (_text.compare(_at, 4, "true") == 0) { value.type = Value::Type::Bool; value.boolean = true; _at += 4; }
            else if (_text.compare(_at, 5, "false") == 0) { value.type = Value::Type::Bool; _at += 5; }
            else if (_text.compare(_at, 4, "null") == 0) { _at += 4; }
            else
            {
                char const* begin = _text.c_str() + _at;
                char* end = nullptr;
                value.number = std::strtod(begin, &end);
                if (end == begin)
                    fail("not a value");
                value.type = Value::Type::Number;
                _at += size_t(end - begin);
            }
            return value;
        }

        std::string const& _text;
        size_t _at = 0;
    };
}

#endif
